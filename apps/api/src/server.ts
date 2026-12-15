import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import {
  LIMITS,
  isBriefResponse,
  validateBriefRequest,
  type BriefResponse,
} from "@tezis/contracts";
import { consumePaidCall, usageToday } from "./usage.js";
import { countBriefs, ensureBrief, seedFromCache } from "./library.js";
import { assistantChat, assistantConfirm } from "./assistant.js";

const PORT = Number(process.env.PORT || 8080);
const MODEL = process.env.OPENAI_MODEL || "gpt-6-luna";
const MOCK = process.env.MOCK_AI === "1";
const DATA_DIR = resolve(process.env.DATA_DIR || "./data");
const CACHE_FILE = join(DATA_DIR, "cache.json");
const DAILY_LIMIT = Number(process.env.DAILY_PAID_LIMIT || 5);
const WEB_DIR = resolve(import.meta.dirname, "../../web/dist");
const MAX_BODY = 64 * 1024;
const WINDOW_MS = 60_000;
const MAX_REQUESTS = 5;

type CachedBrief = Omit<BriefResponse, "id" | "cached">;
type Cache = Record<string, { at: number; brief: CachedBrief }>;

const hits = new Map<string, number[]>();
let cache: Cache = {};
let cacheReady = false;

function clientIp(req: IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length) {
    return forwarded.split(",")[0].trim();
  }
  return req.socket.remoteAddress || "unknown";
}

function rateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((at) => now - at < WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > MAX_REQUESTS;
}

async function loadCache(): Promise<void> {
  if (cacheReady) return;
  cacheReady = true;
  try {
    await mkdir(DATA_DIR, { recursive: true });
    cache = JSON.parse(await readFile(CACHE_FILE, "utf8")) as Cache;
  } catch {
    cache = {};
  }
}

async function saveCache(): Promise<void> {
  const entries = Object.entries(cache)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, 200);
  cache = Object.fromEntries(entries);
  const temporary = `${CACHE_FILE}.tmp`;
  await writeFile(temporary, JSON.stringify(cache), "utf8");
  await rename(temporary, CACHE_FILE);
}

export function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function mockBrief(text: string): CachedBrief {
  const clean = text.trim().replace(/\s+/g, " ");
  const sentences = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
  const first = sentences[0] || "Конспект";
  const title = first.length > 80
    ? first.slice(0, 80).replace(/\s+\S*$/, "")
    : first;
  const summary = sentences.slice(0, 3).join(" ").slice(0, 420);
  const words = clean.split(" ").filter((word) => word.length > 5);
  const bullets = [
    `Главная мысль: ${sentences[0] || title}`,
    `Ключевой фрагмент: ${sentences[1] || summary}`,
    `Контекст: ${words.slice(0, 8).join(" ") || "текст без деталей"}`,
  ].map((line) => line.slice(0, 220));
  return {
    title,
    summary,
    bullets,
    actions: [
      "Проверить факты и имена из текста.",
      "Сформулировать один следующий шаг.",
      "Отправить конспект тому, кто принимает решение.",
    ],
    model: "mock",
  };
}

function extractJson(text: string): unknown {
  const cleaned = text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Модель не вернула JSON.");
  return JSON.parse(cleaned.slice(start, end + 1));
}

async function callModel(text: string): Promise<CachedBrief> {
  if (MOCK) return mockBrief(text);
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("Модель не настроена: нет OPENAI_API_KEY.");

  const schema = {
    type: "object",
    additionalProperties: false,
    properties: {
      title: { type: "string" },
      summary: { type: "string" },
      bullets: { type: "array", items: { type: "string" }, minItems: 3, maxItems: 3 },
      actions: { type: "array", items: { type: "string" }, minItems: 3, maxItems: 3 },
    },
    required: ["title", "summary", "bullets", "actions"],
  };

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: MODEL,
      instructions:
        "Ты редактор. Верни только JSON: title, summary, bullets (ровно 3), " +
        "actions (ровно 3). Пиши по-русски, кратко, только по тексту. " +
        "Не выдумывай факты, числа и имена.",
      input: [{ role: "user", content: text }],
      text: {
        format: { type: "json_schema", name: "tezis_brief", strict: true, schema },
      },
      max_output_tokens: 700,
      reasoning: { effort: "low" },
      store: false,
    }),
    signal: AbortSignal.timeout(60_000),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Модель вернула ${response.status}: ${body.slice(0, 160)}`);
  }
  const payload = (await response.json()) as {
    output_text?: string;
    output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
  };
  const raw = payload.output_text || (payload.output ?? [])
    .flatMap((item) => item.content ?? [])
    .filter((part) => part.type === "output_text" && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("");
  const data = extractJson(raw) as Record<string, unknown>;
  if (
    typeof data.title !== "string" ||
    typeof data.summary !== "string" ||
    !Array.isArray(data.bullets) ||
    !Array.isArray(data.actions)
  ) {
    throw new Error("Модель вернула неполный JSON.");
  }
  return {
    title: data.title.slice(0, 160),
    summary: data.summary.slice(0, 1200),
    bullets: data.bullets.slice(0, 3).map((line) => String(line).slice(0, 240)),
    actions: data.actions.slice(0, 3).map((line) => String(line).slice(0, 240)),
    model: MODEL,
  };
}

function json(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("Запрос слишком большой.");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function handleAssistant(
  req: IncomingMessage,
  res: ServerResponse,
  action: "chat" | "confirm",
): Promise<void> {
  try {
    const data = JSON.parse(await readBody(req)) as Record<string, unknown>;
    const result = action === "chat"
      ? await assistantChat(String(data.message || ""), typeof data.conversation_id === "string" ? data.conversation_id : undefined)
      : await assistantConfirm(String(data.pending_id || ""), Boolean(data.approve));
    json(res, 200, result);
  } catch (error) {
    json(res, 400, { status: "error", answer: error instanceof Error ? error.message : "Некорректный запрос." });
  }
}

async function handleBrief(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const ip = clientIp(req);
  if (rateLimited(ip)) {
    json(res, 429, { error: "Слишком много запросов. Подождите минуту." });
    return;
  }
  let body: unknown;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    json(res, 400, { error: "Ожидается корректный JSON." });
    return;
  }
  const checked = validateBriefRequest(body);
  if (!checked.ok) {
    json(res, 400, { error: checked.error });
    return;
  }
  const { text } = checked.value;
  await loadCache();
  const key = hashText(text);
  const cached = cache[key];
  if (cached) {
    await ensureBrief(key, cached.brief).catch(() => undefined);
    json(res, 200, { id: randomUUID(), ...cached.brief, cached: true });
    return;
  }
  if (!MOCK && !(await consumePaidCall(DAILY_LIMIT))) {
    json(res, 429, {
      error: `Дневной лимит демо: ${DAILY_LIMIT} платных вызовов в сутки. Попробуйте завтра.`,
    });
    return;
  }
  try {
    const brief = await callModel(text);
    cache[key] = { at: Date.now(), brief };
    void saveCache().catch(() => undefined);
    await ensureBrief(key, brief).catch(() => undefined);
    const response: BriefResponse = {
      id: randomUUID(),
      ...brief,
      cached: false,
    };
    if (!isBriefResponse(response)) throw new Error("Ответ не прошёл проверку.");
    json(res, 200, response);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Неизвестная ошибка.";
    json(res, 502, { error: message });
  }
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

async function serveStatic(pathname: string, res: ServerResponse): Promise<void> {
  const relative = pathname === "/" ? "index.html" : pathname.slice(1);
  const candidate = resolve(WEB_DIR, relative);
  const safe = candidate.startsWith(WEB_DIR) && existsSync(candidate) && !candidate.endsWith("/");
  const file = safe ? candidate : join(WEB_DIR, "index.html");
  try {
    const data = await readFile(file);
    res.writeHead(200, {
      "Content-Type": MIME[extname(file)] || "application/octet-stream",
      "Content-Length": data.length,
      "Cache-Control": extname(file) === ".html" ? "no-store" : "public, max-age=3600",
    });
    res.end(data);
  } catch {
    json(res, 404, { error: "Страница не найдена." });
  }
}

const server = createServer((req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  if (url.pathname === "/api/health") {
    void (async () => {
      const current = await usageToday();
      json(res, 200, {
        ok: true,
        model: MOCK ? "mock" : MODEL,
        mock: MOCK,
        limits: LIMITS,
        daily_limit: DAILY_LIMIT,
        used_today: current.count,
        remaining_today: MOCK ? null : Math.max(0, DAILY_LIMIT - current.count),
        library_count: await countBriefs(),
        uptime: Math.round(process.uptime()),
      });
    })();
    return;
  }
  if (url.pathname === "/api/brief") {
    if (req.method !== "POST") {
      json(res, 405, { error: "Метод не разрешён." });
      return;
    }
    void handleBrief(req, res);
    return;
  }
  if (url.pathname === "/api/assistant/chat" || url.pathname === "/api/assistant/confirm") {
    if (req.method !== "POST") {
      json(res, 405, { error: "Метод не разрешён." });
      return;
    }
    void handleAssistant(req, res, url.pathname.endsWith("chat") ? "chat" : "confirm");
    return;
  }
  if (url.pathname.startsWith("/api/")) {
    json(res, 404, { error: "Метод API не найден." });
    return;
  }
  void serveStatic(url.pathname, res);
});

await loadCache();
const seeded = await seedFromCache(
  Object.entries(cache).map(([key, value]) => ({ key, brief: value.brief, at: value.at })),
).catch(() => 0);

server.listen(PORT, "0.0.0.0", () => {
  console.log(`tezis api on :${PORT}, model=${MOCK ? "mock" : MODEL}, seeded=${seeded}`);
});
