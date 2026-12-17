import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

const MAX_ENTRIES = 200;
let dataDir = process.env.DATA_DIR || "./data";
let file = join(dataDir, "response-cache.json");
let entries: Record<string, { expires_at: number; value: unknown }> = {};
let initPromise: Promise<void> | null = null;
let saveChain: Promise<void> = Promise.resolve();

export function normalizeLookupText(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

export function lookupCacheKey(scope: string, payload: Record<string, unknown>): string {
  return createHash("sha256").update(JSON.stringify([scope, payload])).digest("hex");
}

export async function initCache(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      dataDir = process.env.DATA_DIR || "./data";
      file = join(dataDir, "response-cache.json");
      await mkdir(dataDir, { recursive: true });
      try {
        const parsed = JSON.parse(await readFile(file, "utf8")) as Record<string, { expires_at?: number; value?: unknown }>;
        const now = Date.now();
        entries = {};
        for (const [key, entry] of Object.entries(parsed)) {
          if (!entry || typeof entry.expires_at !== "number" || entry.expires_at <= now) continue;
          entries[key] = { expires_at: entry.expires_at, value: entry.value };
        }
      } catch {
        entries = {};
      }
    })();
  }
  await initPromise;
}

function prune(): void {
  const list = Object.entries(entries).sort((a, b) => a[1].expires_at - b[1].expires_at);
  while (list.length > MAX_ENTRIES) {
    const [key] = list.shift()!;
    delete entries[key];
  }
}

function save(): Promise<void> {
  prune();
  saveChain = saveChain
    .then(async () => {
      const tmp = `${file}.tmp`;
      await writeFile(tmp, JSON.stringify(entries), "utf8");
      await rename(tmp, file);
    })
    .catch(() => undefined);
  return saveChain;
}

export async function getCached<T>(key: string): Promise<T | null> {
  await initCache();
  const entry = entries[key];
  if (!entry) return null;
  if (entry.expires_at <= Date.now()) {
    delete entries[key];
    return null;
  }
  return entry.value as T;
}

export async function setCached(key: string, value: unknown, ttlMs: number): Promise<void> {
  await initCache();
  entries[key] = { expires_at: Date.now() + Math.max(1, ttlMs), value };
  await save();
}
