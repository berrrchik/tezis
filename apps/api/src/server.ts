import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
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
import { postOpenAI } from "./model-http.js";
import { initMetrics, startRequest, renderMetrics, getRequests, zeroUsage, type RequestTracker } from "./metrics.js";
import { opsAsk } from "./ops/agent.js";
import { buildSummary } from "./ops/summary.js";
import { initOpsState, listOpsFeed, sendOpsReport, startOpsScheduler } from "./ops/service.js";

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

async function callModel(text: string, tracker: RequestTracker): Promise<CachedBrief> {
  if (MOCK) {
    tracker.addModelCall({ model: "mock", usage: zeroUsage(), durationMs: 0, status: "ok" });
    return mockBrief(text);
  }
  if (!process.env.OPENAI_API_KEY) {
    const error = "Модель не настроена: нет OPENAI_API_KEY.";
    tracker.addModelCall({ model: MODEL, usage: zeroUsage(), durationMs: 0, status: "error", error });
    throw new Error(error);
  }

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

  const result = await postOpenAI(
    "/responses",
    {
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
    },
    60_000,
  );
  if (!result.ok) {
    tracker.addModelCall({
      model: MODEL,
      usage: zeroUsage(),
      durationMs: result.durationMs,
      status: "error",
      retries: result.retries,
      error: result.error,
    });
    throw new Error(result.error);
  }
  const payload = result.data as {
    output_text?: string;
    output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
    usage?: unknown;
  };
  tracker.addModelCall({
    model: MODEL,
    usage: payload.usage,
    durationMs: result.durationMs,
    status: "ok",
    retries: result.retries,
  });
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
  const tracker = await startRequest(
    action === "chat" ? "/api/assistant/chat" : "/api/assistant/confirm",
    "assistant",
  );
  try {
    const data = JSON.parse(await readBody(req)) as Record<string, unknown>;
    const result = action === "chat"
      ? await assistantChat(
          String(data.message || ""),
          typeof data.conversation_id === "string" ? data.conversation_id : undefined,
          tracker,
        )
      : await assistantConfirm(String(data.pending_id || ""), Boolean(data.approve), tracker);
    const status = result.status === "error" ? "error" : "ok";
    await tracker.finish(status, {
      httpStatus: 200,
      ...(status === "error" ? { error: String((result as { answer?: string }).answer || "assistant error") } : {}),
    });
    json(res, 200, result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Некорректный запрос.";
    await tracker.finish("error", { httpStatus: 400, error: message });
    json(res, 400, { status: "error", answer: message });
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
  const tracker = await startRequest("/api/brief", "brief");
  await loadCache();
  const key = hashText(text);
  const cached = cache[key];
  if (cached) {
    await ensureBrief(key, cached.brief).catch(() => undefined);
    const response: BriefResponse = { id: randomUUID(), ...cached.brief, cached: true };
    await tracker.finish("ok", { httpStatus: 200, cached: true });
    json(res, 200, response);
    return;
  }
  if (!MOCK && !(await consumePaidCall(DAILY_LIMIT))) {
    const error = `Дневной лимит демо: ${DAILY_LIMIT} платных вызовов в сутки. Попробуйте завтра.`;
    await tracker.finish("error", { httpStatus: 429, error });
    json(res, 429, { error });
    return;
  }
  try {
    const brief = await callModel(text, tracker);
    cache[key] = { at: Date.now(), brief };
    void saveCache().catch(() => undefined);
    await ensureBrief(key, brief).catch(() => undefined);
    const response: BriefResponse = {
      id: randomUUID(),
      ...brief,
      cached: false,
    };
    if (!isBriefResponse(response)) throw new Error("Ответ не прошёл проверку.");
    await tracker.finish("ok", { httpStatus: 200 });
    json(res, 200, response);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Неизвестная ошибка.";
    await tracker.finish("error", { httpStatus: 502, error: message });
    json(res, 502, { error: message });
  }
}

function sameToken(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function opsAuthorized(req: IncomingMessage): boolean {
  const expected = process.env.OPS_TOKEN;
  if (!expected) return true;
  const given = req.headers["x-ops-token"];
  return typeof given === "string" && sameToken(given, expected);
}

function proxyGrafana(req: IncomingMessage, res: ServerResponse, url: URL): void {
  const base = process.env.GRAFANA_URL;
  if (!base) {
    json(res, 404, { error: "Grafana не настроена." });
    return;
  }
  let target: URL;
  try {
    target = new URL(url.pathname + url.search, base);
  } catch {
    json(res, 502, { error: "Grafana недоступна." });
    return;
  }
  const headers: Record<string, string | string[] | undefined> = { ...req.headers };
  headers.host = target.host;
  headers["x-forwarded-host"] = req.headers.host || "";
  headers["x-forwarded-proto"] = "https";
  const proxyReq = httpRequest(
    {
      hostname: target.hostname,
      port: target.port || 80,
      path: target.pathname + target.search,
      method: req.method,
      headers,
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );
  proxyReq.on("error", () => {
    if (!res.headersSent) json(res, 502, { error: "Grafana недоступна." });
    else res.end();
  });
  req.pipe(proxyReq);
}

async function handleOps(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  if (!opsAuthorized(req)) {
    json(res, 401, { error: "Нужен токен наблюдателя." });
    return;
  }
  const path = url.pathname;
  try {
    if (path === "/api/ops/summary") {
      if (req.method !== "GET") {
        json(res, 405, { error: "Метод не разрешён." });
        return;
      }
      const minutes = Number(url.searchParams.get("minutes") || 60);
      json(res, 200, await buildSummary(minutes));
      return;
    }
    if (path === "/api/ops/reports") {
      if (req.method !== "GET") {
        json(res, 405, { error: "Метод не разрешён." });
        return;
      }
      const limit = Number(url.searchParams.get("limit") || 20);
      json(res, 200, { items: await listOpsFeed(limit) });
      return;
    }
    if (path === "/api/ops/requests") {
      if (req.method !== "GET") {
        json(res, 405, { error: "Метод не разрешён." });
        return;
      }
      const sortRaw = url.searchParams.get("sort");
      const sort = sortRaw === "cost" || sortRaw === "duration" ? sortRaw : "recent";
      const rows = await getRequests({
        minutes: Number(url.searchParams.get("minutes") || 60),
        limit: Number(url.searchParams.get("limit") || 10),
        sort,
        onlyErrors: url.searchParams.get("only_errors") === "1",
        includeEmbeddings: url.searchParams.get("include_embeddings") === "1",
      });
      json(res, 200, { items: rows });
      return;
    }
    if (path === "/api/ops/ask") {
      if (req.method !== "POST") {
        json(res, 405, { error: "Метод не разрешён." });
        return;
      }
      const data = JSON.parse(await readBody(req)) as Record<string, unknown>;
      const tracker = await startRequest("/api/ops/ask", "ops");
      const result = await opsAsk(String(data.question || ""), tracker);
      const status = result.status === "error" ? "error" : "ok";
      await tracker.finish(status, {
        httpStatus: 200,
        ...(status === "error" ? { error: result.answer } : {}),
      });
      json(res, 200, {
        ...result,
        usage: {
          calls: tracker.calls,
          tokens: tracker.tokens,
          cost_usd: tracker.cost_usd,
          retries: tracker.retries,
        },
      });
      return;
    }
    if (path === "/api/ops/report/send") {
      if (req.method !== "POST") {
        json(res, 405, { error: "Метод не разрешён." });
        return;
      }
      const out = await sendOpsReport("manual");
      json(res, 200, { report: out.report });
      return;
    }
    json(res, 404, { error: "Метод API не найден." });
  } catch (error) {
    json(res, 400, { error: error instanceof Error ? error.message : "Некорректный запрос." });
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
  if (url.pathname === "/metrics") {
    if (req.method !== "GET") {
      json(res, 405, { error: "Метод не разрешён." });
      return;
    }
    void renderMetrics()
      .then((rendered) => {
        res.writeHead(200, {
          "Content-Type": rendered.contentType,
          "Cache-Control": "no-store",
        });
        res.end(rendered.body);
      })
      .catch(() => json(res, 500, { error: "Метрики недоступны." }));
    return;
  }
  if (url.pathname.startsWith("/api/ops/")) {
    void handleOps(req, res, url);
    return;
  }
  if (url.pathname === "/grafana" || url.pathname.startsWith("/grafana/")) {
    proxyGrafana(req, res, url);
    return;
  }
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
await initMetrics();
await initOpsState();
startOpsScheduler();

server.listen(PORT, "0.0.0.0", () => {
  console.log(`tezis api on :${PORT}, model=${MOCK ? "mock" : MODEL}, seeded=${seeded}`);
});
