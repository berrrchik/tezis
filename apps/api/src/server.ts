import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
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
import { consumePaidRequest, usageToday } from "./usage.js";
import { countBriefs, ensureBrief, getAllBriefs, libraryVersion, seedFromCache } from "./library.js";
import { buildLibraryMap, findLibraryPath } from "./library-map.js";
import { assistantChat, assistantConfirm } from "./assistant.js";
import { ModelError, postOpenAI } from "./model-http.js";
import {
  initMetrics,
  startRequest,
  renderMetrics,
  getRequests,
  getDailyTotals,
  recordCacheEvent,
  zeroUsage,
  type RequestTracker,
} from "./metrics.js";
import { initCache, getCached, setCached, lookupCacheKey, normalizeLookupText } from "./cache.js";
import {
  checkServiceBudget,
  checkUserRequest,
  reserveUserRequest,
  resetAtUTC,
  retryAfterSeconds,
  userDailyLimit,
} from "./limits.js";
import { opsAsk } from "./ops/agent.js";
import { buildSummary } from "./ops/summary.js";
import { initOpsState, listOpsFeed, startOpsScheduler } from "./ops/service.js";

const PORT = Number(process.env.PORT || 8080);
const MODEL = process.env.OPENAI_MODEL || "gpt-6-luna";
const MOCK = process.env.MOCK_AI === "1";
const DATA_DIR = resolve(process.env.DATA_DIR || "./data");
const CACHE_FILE = join(DATA_DIR, "cache.json");
const DAILY_LIMIT = Number(process.env.DAILY_PAID_LIMIT || 5);
const CHEAP_MAX_CHARS = Number(process.env.CHEAP_MAX_CHARS ?? 700);
const CHEAP_SERVICE_TIER = (process.env.CHEAP_SERVICE_TIER || "flex").trim().toLowerCase();
const ASSISTANT_CACHE_TTL_MS = Number(process.env.ASSISTANT_CACHE_TTL_MS || 300_000);
const OPS_CACHE_TTL_MS = Number(process.env.OPS_CACHE_TTL_MS || 60_000);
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

type RateLimitResult = { limited: boolean; retryAfterSec: number };

function rateLimited(ip: string): RateLimitResult {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((at) => now - at < WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  if (recent.length <= MAX_REQUESTS) return { limited: false, retryAfterSec: 0 };
  const retryAfterSec = Math.max(1, Math.ceil((recent[0] + WINDOW_MS - now) / 1000));
  return { limited: true, retryAfterSec };
}

function rateLimitResponse(res: ServerResponse, result: RateLimitResult): void {
  setRetryAfter(res, result.retryAfterSec);
  json(res, 429, {
    error: `Слишком много запросов с этого адреса: не больше ${MAX_REQUESTS} в минуту. Подождите немного.`,
    code: "rate_limit",
    limit: MAX_REQUESTS,
    retry_after: result.retryAfterSec,
    reset_at: new Date(Date.now() + result.retryAfterSec * 1000).toISOString(),
  });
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
  const tiers: Array<"standard" | "flex"> = [];
  if (CHEAP_MAX_CHARS > 0 && text.length <= CHEAP_MAX_CHARS && CHEAP_SERVICE_TIER === "flex") {
    tiers.push("flex");
  }
  tiers.push("standard");

  let lastError: Extract<Awaited<ReturnType<typeof postOpenAI>>, { ok: false }> | null = null;
  for (const tier of tiers) {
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
        ...(tier === "flex" ? { service_tier: "flex" } : {}),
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
        tier,
      });
      lastError = result;
      const fallbackAllowed =
        tier === "flex" &&
        !["budget_exhausted", "queue_full", "queue_timeout", "not_configured"].includes(result.errorKind);
      if (fallbackAllowed) continue;
      throw new ModelError(result);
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
      tier,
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
  throw new ModelError(lastError ?? { error: "Модель недоступна.", errorKind: "server_error", httpStatus: 503 });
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

function setRetryAfter(res: ServerResponse, seconds?: number): void {
  if (seconds && Number.isFinite(seconds)) res.setHeader("Retry-After", String(Math.max(1, Math.ceil(seconds))));
}

async function preflightPaidRequest(req: IncomingMessage, res: ServerResponse, tracker: RequestTracker): Promise<boolean> {
  const budget = await checkServiceBudget();
  if (!budget.ok) {
    setRetryAfter(res, budget.retry_after);
    await tracker.finish("error", { httpStatus: 429, error: budget.message });
    json(res, 429, {
      error: budget.message,
      code: "service_budget",
      budget_usd: budget.budget_usd,
      spent_usd: budget.spent_usd,
      retry_after: budget.retry_after,
      reset_at: budget.reset_at,
    });
    return false;
  }
  const ip = clientIp(req);
  const userCheck = await checkUserRequest(ip);
  if (!userCheck.ok) {
    const error = `Дневной лимит запросов для пользователя исчерпан: ${userCheck.limit} в сутки. Попробуйте после 00:00 UTC.`;
    setRetryAfter(res, userCheck.retry_after);
    await tracker.finish("error", { httpStatus: 429, error });
    json(res, 429, {
      error,
      code: "user_limit",
      limit: userCheck.limit,
      remaining: 0,
      retry_after: userCheck.retry_after,
      reset_at: userCheck.reset_at,
    });
    return false;
  }
  if (!MOCK) {
    const allowed = await consumePaidRequest(DAILY_LIMIT);
    if (!allowed) {
      const retryAfter = retryAfterSeconds();
      const resetAt = resetAtUTC();
      const error = `Дневной лимит сервиса исчерпан: ${DAILY_LIMIT} платных запросов в сутки. Попробуйте после 00:00 UTC.`;
      setRetryAfter(res, retryAfter);
      await tracker.finish("error", { httpStatus: 429, error });
      json(res, 429, {
        error,
        code: "global_limit",
        limit: DAILY_LIMIT,
        remaining: 0,
        retry_after: retryAfter,
        reset_at: resetAt,
      });
      return false;
    }
  }
  const user = await reserveUserRequest(ip);
  if (!user.ok) {
    const error = `Дневной лимит запросов для пользователя исчерпан: ${user.limit} в сутки. Попробуйте после 00:00 UTC.`;
    setRetryAfter(res, user.retry_after);
    await tracker.finish("error", { httpStatus: 429, error });
    json(res, 429, {
      error,
      code: "user_limit",
      limit: user.limit,
      remaining: 0,
      retry_after: user.retry_after,
      reset_at: user.reset_at,
    });
    return false;
  }
  return true;
}

function modelErrorResponse(res: ServerResponse, error: ModelError) {
  const status =
    error.kind === "budget_exhausted"
      ? 429
      : error.kind === "timeout"
        ? 504
        : error.kind === "queue_full" || error.kind === "queue_timeout" || error.kind === "not_configured"
          ? 503
          : 502;
  const code =
    error.kind === "timeout"
      ? "model_timeout"
      : error.kind === "budget_exhausted"
        ? "service_budget"
        : error.kind;
  setRetryAfter(res, error.retryAfterSec);
  return { status, code };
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
    const message = String(data.message || "");
    const conversationId =
      typeof data.conversation_id === "string" && data.conversation_id.trim()
        ? data.conversation_id.trim()
        : undefined;
    let cacheKey: string | null = null;
    if (action === "chat" && !conversationId && message.trim() && message.length <= 2000) {
      cacheKey = lookupCacheKey("assistant-chat", {
        message: normalizeLookupText(message),
        library: await libraryVersion(),
        model: MODEL,
      });
      const cached = await getCached<Record<string, unknown>>(cacheKey);
      if (cached) {
        recordCacheEvent("/api/assistant/chat", true);
        await tracker.finish("ok", { httpStatus: 200, cached: true, cache: "hit" });
        json(res, 200, { ...cached, cached: true });
        return;
      }
      recordCacheEvent("/api/assistant/chat", false);
    }
    if (action === "chat" && message.trim() && message.length <= 2000) {
      if (!(await preflightPaidRequest(req, res, tracker))) return;
    }
    const result = action === "chat"
      ? await assistantChat(message, conversationId, tracker)
      : await assistantConfirm(String(data.pending_id || ""), Boolean(data.approve), tracker);
    if (action === "chat" && cacheKey && result.status === "answer") {
      await setCached(cacheKey, result, ASSISTANT_CACHE_TTL_MS);
    }
    const status = result.status === "error" ? "error" : "ok";
    await tracker.finish(status, {
      httpStatus: 200,
      ...(status === "error" ? { error: String((result as { answer?: string }).answer || "assistant error") } : {}),
      ...(action === "chat" ? { cache: cacheKey ? "miss" : undefined } : {}),
    });
    json(res, 200, result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Некорректный запрос.";
    await tracker.finish("error", { httpStatus: 400, error: message });
    json(res, 400, { status: "error", answer: message, error: message });
  }
}

async function handleBrief(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const limited = rateLimited(clientIp(req));
  if (limited.limited) {
    rateLimitResponse(res, limited);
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
    recordCacheEvent("/api/brief", true);
    const response: BriefResponse = { id: randomUUID(), ...cached.brief, cached: true };
    await tracker.finish("ok", { httpStatus: 200, cached: true, cache: "hit" });
    json(res, 200, response);
    return;
  }
  recordCacheEvent("/api/brief", false);
  if (!(await preflightPaidRequest(req, res, tracker))) return;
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
    await tracker.finish("ok", { httpStatus: 200, cached: false, cache: "miss" });
    json(res, 200, response);
  } catch (error) {
    if (error instanceof ModelError) {
      const { status, code } = modelErrorResponse(res, error);
      await tracker.finish("error", { httpStatus: status, error: error.message });
      json(res, status, { error: error.message, code });
      return;
    }
    const message = error instanceof Error ? error.message : "Неизвестная ошибка.";
    await tracker.finish("error", { httpStatus: 502, error: message });
    json(res, 502, { error: message, code: "model_error" });
  }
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
      const limited = rateLimited(clientIp(req));
      if (limited.limited) {
        rateLimitResponse(res, limited);
        return;
      }
      const data = JSON.parse(await readBody(req)) as Record<string, unknown>;
      const question = String(data.question || "");
      const tracker = await startRequest("/api/ops/ask", "ops");
      let cacheKey: string | null = null;
      if (question.trim() && question.length <= 1000) {
        cacheKey = lookupCacheKey("ops-ask", { question: normalizeLookupText(question), model: MODEL });
        const cached = await getCached<Record<string, unknown>>(cacheKey);
        if (cached) {
          recordCacheEvent("/api/ops/ask", true);
          await tracker.finish("ok", { httpStatus: 200, cached: true, cache: "hit" });
          json(res, 200, {
            ...cached,
            cached: true,
            usage: { calls: 0, tokens: zeroUsage(), cost_usd: 0, retries: 0 },
          });
          return;
        }
        recordCacheEvent("/api/ops/ask", false);
        if (!(await preflightPaidRequest(req, res, tracker))) return;
      }
      const result = await opsAsk(question, tracker);
      if (cacheKey && result.status === "answer") {
        await setCached(cacheKey, result, OPS_CACHE_TTL_MS);
      }
      const status = result.status === "error" ? "error" : "ok";
      await tracker.finish(status, {
        httpStatus: 200,
        ...(status === "error" ? { error: result.answer } : {}),
        ...(cacheKey ? { cache: "miss" } : {}),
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

async function handleLibraryMap(res: ServerResponse, url: URL): Promise<void> {
  try {
    const briefs = await getAllBriefs();
    if (url.pathname === "/api/library/map/path") {
      const from = (url.searchParams.get("from") || "").trim();
      const to = (url.searchParams.get("to") || "").trim();
      if (!from || !to) {
        json(res, 400, { error: "Нужны параметры from и to.", code: "missing_params" });
        return;
      }
      const result = findLibraryPath(briefs, from, to);
      if (result.code === "brief_not_found") {
        json(res, 404, { error: "Конспект не найден.", code: "brief_not_found" });
        return;
      }
      json(res, 200, { ok: true, ...result });
      return;
    }
    json(res, 200, { ok: true, ...buildLibraryMap(briefs) });
  } catch {
    json(res, 500, { error: "Не удалось собрать карту знаний.", code: "map_error" });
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
  if (url.pathname === "/api/library/map" || url.pathname === "/api/library/map/path") {
    if (req.method !== "GET") {
      json(res, 405, { error: "Метод не разрешён.", code: "method_not_allowed" });
      return;
    }
    void handleLibraryMap(res, url);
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
      const daily = await getDailyTotals();
      json(res, 200, {
        ok: true,
        model: MOCK ? "mock" : MODEL,
        mock: MOCK,
        limits: LIMITS,
        daily_limit: DAILY_LIMIT,
        used_today: current.count,
        remaining_today: MOCK ? null : Math.max(0, DAILY_LIMIT - current.count),
        daily_budget_usd: daily.budget_usd,
        spent_today_usd: daily.cost_usd,
        user_daily_limit: userDailyLimit(),
        queue_max: Math.max(1, Number(process.env.MODEL_MAX_CONCURRENT || 2)),
        queue_size: Math.max(0, Number(process.env.MODEL_MAX_QUEUE || 2)),
        model_timeout_ms: Number(process.env.MODEL_TIMEOUT_MS || 25000),
        cache_ttl_sec: Math.round(ASSISTANT_CACHE_TTL_MS / 1000),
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
await initCache();
await initOpsState();
startOpsScheduler();

server.listen(PORT, "0.0.0.0", () => {
  console.log(`tezis api on :${PORT}, model=${MOCK ? "mock" : MODEL}, seeded=${seeded}`);
});
