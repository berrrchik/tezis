import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { postOpenAI } from "./model-http.js";
import { recordEmbeddingCall } from "./metrics.js";

const DATA_DIR = process.env.DATA_DIR || "./data";
const FILE = join(DATA_DIR, "library.json");
const MOCK = process.env.MOCK_AI === "1";

export type BriefInput = {
  title: string;
  summary: string;
  bullets: string[];
  actions: string[];
};

export type BriefRecord = BriefInput & {
  id: string;
  source_hash?: string;
  created_at: string;
  updated_at: string;
  vector: number[];
};

type Store = { briefs: BriefRecord[] };
let store: Store = { briefs: [] };
let ready = false;
let fileStamp = "";
let loadChain: Promise<void> = Promise.resolve();

async function currentFileStamp(): Promise<string> {
  try {
    const info = await stat(FILE);
    return `${info.ino}:${info.size}:${info.mtimeMs}`;
  } catch {
    return "";
  }
}

export async function libraryVersion(): Promise<string> {
  await load();
  return createHash("sha256")
    .update(store.briefs.map((brief) => `${brief.id}:${brief.updated_at}`).join("|"))
    .digest("hex")
    .slice(0, 16);
}

function content(record: BriefInput): string {
  return [record.title, record.summary, ...record.bullets, ...record.actions].join("\n");
}

async function embed(text: string): Promise<number[]> {
  if (MOCK || !process.env.OPENAI_API_KEY) return [];
  const result = await postOpenAI(
    "/embeddings",
    { model: "text-embedding-3-small", input: text.slice(0, 6000) },
    30_000,
  );
  if (!result.ok) {
    await recordEmbeddingCall({
      durationMs: result.durationMs,
      status: "error",
      retries: result.retries,
      error: result.error,
    }).catch(() => undefined);
    return [];
  }
  const data = result.data as { data?: Array<{ embedding: number[] }>; usage?: unknown };
  await recordEmbeddingCall({
    usage: data.usage,
    durationMs: result.durationMs,
    status: "ok",
    retries: result.retries,
  }).catch(() => undefined);
  return data.data?.[0]?.embedding || [];
}

async function load(): Promise<void> {
  const run = loadChain.then(async () => {
    const stamp = await currentFileStamp();
    if (ready && stamp === fileStamp) return;
    try {
      await mkdir(DATA_DIR, { recursive: true });
      const parsed = JSON.parse(await readFile(FILE, "utf8")) as Partial<Store> | null;
      store = { briefs: Array.isArray(parsed?.briefs) ? parsed.briefs : [] };
    } catch {
      store = { briefs: [] };
    }
    fileStamp = await currentFileStamp();
    ready = true;
  });
  loadChain = run.catch(() => undefined);
  await run;
}

async function persist(): Promise<void> {
  const tmp = `${FILE}.tmp`;
  await writeFile(tmp, JSON.stringify(store, null, 2), "utf8");
  await rename(tmp, FILE);
  fileStamp = await currentFileStamp();
}

export async function replaceAllBriefs(briefs: BriefRecord[]): Promise<void> {
  await load();
  store = {
    briefs: briefs.map((record) => ({
      ...record,
      bullets: [...record.bullets],
      actions: [...record.actions],
      vector: [...(record.vector || [])],
    })),
  };
  await persist();
}

export async function clearAllBriefs(): Promise<void> {
  await load();
  store = { briefs: [] };
  await persist();
}

export async function seedFromCache(
  entries: Array<{ key: string; brief: BriefInput; at?: number }>,
): Promise<number> {
  await load();
  if (store.briefs.length > 0) return 0;
  let added = 0;
  for (const entry of entries) {
    const hash = entry.key.slice(0, 8);
    if (store.briefs.some((item) => item.id === `br_${hash}`)) continue;
    const at = new Date(entry.at || Date.now()).toISOString();
    store.briefs.push({
      ...entry.brief,
      id: `br_${hash}`,
      source_hash: entry.key,
      created_at: at,
      updated_at: at,
      vector: [],
    });
    added += 1;
  }
  if (added > 0) await persist();
  return added;
}

export async function ensureBrief(sourceHash: string, brief: BriefInput): Promise<BriefRecord> {
  await load();
  const existing = store.briefs.find((item) => item.source_hash === sourceHash || item.id === `br_${sourceHash.slice(0, 8)}`);
  if (existing) return existing;
  const now = new Date().toISOString();
  const record: BriefRecord = {
    ...brief,
    id: `br_${sourceHash.slice(0, 8)}`,
    source_hash: sourceHash,
    created_at: now,
    updated_at: now,
    vector: await embed(content(brief)),
  };
  store.briefs.push(record);
  await persist();
  return record;
}

export async function createBrief(input: BriefInput): Promise<BriefRecord> {
  await load();
  const now = new Date().toISOString();
  const record: BriefRecord = {
    ...input,
    id: `br_${randomUUID().slice(0, 8)}`,
    created_at: now,
    updated_at: now,
    vector: await embed(content(input)),
  };
  store.briefs.push(record);
  await persist();
  return record;
}

export async function updateBrief(
  id: string,
  patch: { title?: string; summary?: string },
): Promise<BriefRecord | null> {
  await load();
  const record = store.briefs.find((item) => item.id === id);
  if (!record) return null;
  if (patch.title !== undefined) record.title = patch.title;
  if (patch.summary !== undefined) record.summary = patch.summary;
  record.updated_at = new Date().toISOString();
  record.vector = await embed(content(record));
  await persist();
  return record;
}

export async function deleteBrief(id: string): Promise<boolean> {
  await load();
  const index = store.briefs.findIndex((item) => item.id === id);
  if (index < 0) return false;
  store.briefs.splice(index, 1);
  await persist();
  return true;
}

export async function getBrief(id: string): Promise<BriefRecord | null> {
  await load();
  return store.briefs.find((item) => item.id === id) || null;
}

function tokens(text: string): string[] {
  return (text.toLowerCase().match(/[a-zа-яё0-9_]{3,}/g) || []).filter(
    (token) => !["что", "как", "про", "для", "или", "это", "все", "всё"].includes(token),
  );
}

function cosine(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / ((Math.sqrt(na) || 1) * (Math.sqrt(nb) || 1));
}

export async function searchBriefs(query: string, limit = 3): Promise<BriefRecord[]> {
  await load();
  const qTokens = tokens(query);
  let embedded = false;
  if (!MOCK && process.env.OPENAI_API_KEY) {
    for (const record of store.briefs) {
      if (!record.vector.length) {
        record.vector = await embed(content(record));
        if (record.vector.length) embedded = true;
      }
    }
  }
  const qVector = await embed(query);
  if (embedded) await persist().catch(() => undefined);
  const scored = store.briefs.map((record) => {
    const haystack = content(record).toLowerCase();
    const hits = qTokens.filter((token) => haystack.includes(token)).length;
    const lexical = qTokens.length ? hits / qTokens.length : 0;
    const semantic = cosine(qVector, record.vector);
    const score = qVector.length ? 0.7 * semantic + 0.3 * lexical : lexical;
    return { record, score };
  });
  return scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, Math.min(5, limit)))
    .map((item) => item.record);
}

export async function listBriefs(
  limit = 10,
  from?: string,
  to?: string,
): Promise<BriefRecord[]> {
  await load();
  return store.briefs
    .filter((item) => (!from || item.created_at >= from) && (!to || item.created_at <= to))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, Math.max(1, Math.min(50, limit)));
}

export async function getAllBriefs(): Promise<BriefRecord[]> {
  await load();
  return store.briefs
    .slice()
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
    .map((record) => ({
      ...record,
      bullets: [...(record.bullets || [])],
      actions: [...(record.actions || [])],
      vector: [...(record.vector || [])],
    }));
}

export async function countBriefs(query?: string): Promise<number> {
  await load();
  if (!query) return store.briefs.length;
  const qTokens = tokens(query);
  return store.briefs.filter((record) => {
    const haystack = content(record).toLowerCase();
    return qTokens.some((token) => haystack.includes(token));
  }).length;
}

export function summaryOf(record: BriefRecord) {
  return {
    id: record.id,
    title: record.title,
    summary: record.summary,
    bullets: record.bullets,
    actions: record.actions,
    created_at: record.created_at,
    updated_at: record.updated_at,
  };
}
