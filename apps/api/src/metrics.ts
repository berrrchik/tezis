import { Counter, Gauge, Histogram, Registry } from "prom-client";
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { todayUTC } from "./quota.js";

export type RequestKind = "brief" | "assistant" | "ops" | "embedding";
export type TokenType = "input" | "cached_input" | "output" | "reasoning";
export type TokenUsage = {
  input_tokens: number;
  cached_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  total_tokens: number;
};
export type ToolCall = { name: string; status: "ok" | "error" | "pending"; error?: string };
export type RequestRecord = {
  id: string;
  ts: string;
  started_at: string;
  route: string;
  kind: RequestKind;
  model: string;
  status: "ok" | "error";
  http_status: number | null;
  duration_ms: number;
  tokens: TokenUsage;
  cost_usd: number;
  calls: number;
  retries: number;
  tools: ToolCall[];
  cached: boolean;
  cache?: "hit" | "miss";
  tier?: "standard" | "flex" | "mixed";
  error?: string;
};

const MAX_RECORDS = 5000;
const KEEP_RECORDS = 4000;
const LATENCY_BUCKETS = [0.05, 0.1, 0.25, 0.5, 1, 2, 3, 5, 8, 13, 21, 34, 60, 120];
const REQUEST_BUCKETS = [0.05, 0.1, 0.25, 0.5, 1, 2, 3, 5, 8, 13, 21, 34, 60, 120];

const register = new Registry();

const modelCalls = new Counter({
  name: "tezis_model_calls_total",
  help: "Вызовы модели по маршруту, виду, модели и статусу",
  labelNames: ["route", "kind", "model", "status"],
  registers: [register],
});
const modelTokens = new Counter({
  name: "tezis_model_tokens_total",
  help: "Токены модели по маршруту, виду, модели и типу",
  labelNames: ["route", "kind", "model", "type"],
  registers: [register],
});
const modelCost = new Counter({
  name: "tezis_model_cost_usd_total",
  help: "Стоимость вызовов модели в USD",
  labelNames: ["route", "kind", "model"],
  registers: [register],
});
const modelLatency = new Histogram({
  name: "tezis_model_latency_seconds",
  help: "Задержка вызова модели в секундах",
  labelNames: ["route", "kind", "model", "status"],
  buckets: LATENCY_BUCKETS,
  registers: [register],
});
const modelRetries = new Counter({
  name: "tezis_model_retries_total",
  help: "Повторы обращений к модели",
  labelNames: ["route", "kind", "model"],
  registers: [register],
});
const toolCalls = new Counter({
  name: "tezis_tool_calls_total",
  help: "Вызовы инструментов агента",
  labelNames: ["tool", "status"],
  registers: [register],
});
const requestsCounter = new Counter({
  name: "tezis_requests_total",
  help: "Запросы к сервису с инструментацией",
  labelNames: ["route", "kind", "status"],
  registers: [register],
});
const requestDuration = new Histogram({
  name: "tezis_request_duration_seconds",
  help: "Длительность запроса к сервису в секундах",
  labelNames: ["route", "status"],
  buckets: REQUEST_BUCKETS,
  registers: [register],
});
const dailyCostGauge = new Gauge({
  name: "tezis_daily_cost_usd",
  help: "Расход модели за текущие сутки UTC в USD",
  registers: [register],
});
const dailyBudgetGauge = new Gauge({
  name: "tezis_daily_budget_usd",
  help: "Дневной бюджет на модель в USD",
  registers: [register],
});
const dailyRequestsGauge = new Gauge({
  name: "tezis_daily_requests",
  help: "Запросы за текущие сутки UTC",
  registers: [register],
});
const dailyErrorsGauge = new Gauge({
  name: "tezis_daily_errors",
  help: "Ошибочные запросы за текущие сутки UTC",
  registers: [register],
});
const cacheHitsCounter = new Counter({
  name: "tezis_cache_hits_total",
  help: "Попадания в кэш ответов",
  labelNames: ["route"],
  registers: [register],
});
const cacheMissesCounter = new Counter({
  name: "tezis_cache_misses_total",
  help: "Промахи кэша ответов",
  labelNames: ["route"],
  registers: [register],
});
const queueDepthGauge = new Gauge({
  name: "tezis_model_queue_depth",
  help: "Сколько вызовов модели ждёт в очереди",
  registers: [register],
});
const activeCallsGauge = new Gauge({
  name: "tezis_model_active_calls",
  help: "Сколько вызовов модели выполняется сейчас",
  registers: [register],
});
const queueWaitHistogram = new Histogram({
  name: "tezis_model_queue_wait_seconds",
  help: "Ожидание в очереди перед вызовом модели",
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 60],
  registers: [register],
});
const queueRejectedCounter = new Counter({
  name: "tezis_queue_rejected_total",
  help: "Отказы очереди вызовов модели",
  labelNames: ["reason"],
  registers: [register],
});
const tierCallsCounter = new Counter({
  name: "tezis_model_tier_calls_total",
  help: "Вызовы модели по тарифу standard/flex",
  labelNames: ["route", "model", "tier", "status"],
  registers: [register],
});
const limitRejectionsCounter = new Counter({
  name: "tezis_limit_rejections_total",
  help: "Отказы по лимитам пользователя и бюджету сервиса",
  labelNames: ["reason"],
  registers: [register],
});
const recentRequestsGauge = new Gauge({
  name: "tezis_recent_requests",
  help: "Запросы за последние 2 минуты",
  registers: [register],
});
const recentErrorsGauge = new Gauge({
  name: "tezis_recent_errors",
  help: "Ошибочные запросы за последние 2 минуты",
  registers: [register],
});
const hourRequestsGauge = new Gauge({
  name: "tezis_hour_requests",
  help: "Запросы за последний час (без внутренних эмбеддингов)",
  registers: [register],
});
const hourErrorRateGauge = new Gauge({
  name: "tezis_hour_error_rate",
  help: "Доля ошибок за последний час",
  registers: [register],
});
const hourP95Gauge = new Gauge({
  name: "tezis_hour_p95_seconds",
  help: "p95 длительности запросов за последний час",
  registers: [register],
});
const hourRetriesGauge = new Gauge({
  name: "tezis_hour_retries",
  help: "Повторы за последний час",
  registers: [register],
});
const hourCostByRouteGauge = new Gauge({
  name: "tezis_hour_cost_usd",
  help: "Стоимость модели по маршрутам за последний час",
  labelNames: ["route"],
  registers: [register],
});
const hourCostByModelGauge = new Gauge({
  name: "tezis_hour_cost_usd_by_model",
  help: "Стоимость модели по моделям за последний час",
  labelNames: ["model"],
  registers: [register],
});
const hourTokensGauge = new Gauge({
  name: "tezis_hour_tokens",
  help: "Токены по типам за последний час",
  labelNames: ["type"],
  registers: [register],
});
const hourToolCallsGauge = new Gauge({
  name: "tezis_hour_tool_calls",
  help: "Вызовы инструментов за последний час",
  labelNames: ["tool"],
  registers: [register],
});

export const PRICING_SOURCE =
  "OpenAI API pricing, проверено 2026-12-17: gpt-6-luna standard вход $0.10/1M, " +
  "кэш-вход $0.01/1M, выход $0.50/1M; flex вход $0.05/1M, кэш-вход $0.005/1M, " +
  "выход $0.25/1M; text-embedding-3-small $0.02/1M";

export type Pricing = {
  inputPerMillionUsd: number;
  cachedInputPerMillionUsd: number;
  outputPerMillionUsd: number;
  flexInputPerMillionUsd: number;
  flexCachedInputPerMillionUsd: number;
  flexOutputPerMillionUsd: number;
  embeddingPerMillionUsd: number;
};

function envPrice(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

export function pricing(): Pricing {
  return {
    inputPerMillionUsd: envPrice("OPENAI_INPUT_USD_PER_MTOK", 0.1),
    cachedInputPerMillionUsd: envPrice("OPENAI_CACHED_INPUT_USD_PER_MTOK", 0.01),
    outputPerMillionUsd: envPrice("OPENAI_OUTPUT_USD_PER_MTOK", 0.5),
    flexInputPerMillionUsd: envPrice("OPENAI_FLEX_INPUT_USD_PER_MTOK", 0.05),
    flexCachedInputPerMillionUsd: envPrice("OPENAI_FLEX_CACHED_INPUT_USD_PER_MTOK", 0.005),
    flexOutputPerMillionUsd: envPrice("OPENAI_FLEX_OUTPUT_USD_PER_MTOK", 0.25),
    embeddingPerMillionUsd: envPrice("OPENAI_EMBEDDING_USD_PER_MTOK", 0.02),
  };
}

export function dailyBudgetUsd(): number {
  const raw = process.env.OPS_DAILY_BUDGET_USD;
  if (raw === undefined || raw === "") return 0.5;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : 0.5;
}

export function zeroUsage(): TokenUsage {
  return { input_tokens: 0, cached_tokens: 0, output_tokens: 0, reasoning_tokens: 0, total_tokens: 0 };
}

export function normalizeUsage(raw: unknown): TokenUsage {
  if (!raw || typeof raw !== "object") return zeroUsage();
  const data = raw as Record<string, any>;
  const input = Number(data.input_tokens ?? data.prompt_tokens ?? 0) || 0;
  const cachedRaw = Number(
    data.cached_tokens ??
      data.input_tokens_details?.cached_tokens ??
      data.prompt_tokens_details?.cached_tokens ??
      0,
  ) || 0;
  const output = Number(data.output_tokens ?? 0) || 0;
  const reasoning = Number(
    data.reasoning_tokens ?? data.output_tokens_details?.reasoning_tokens ?? 0,
  ) || 0;
  const total = Number(data.total_tokens ?? input + output) || 0;
  return {
    input_tokens: Math.max(0, input),
    cached_tokens: Math.max(0, Math.min(cachedRaw, input)),
    output_tokens: Math.max(0, output),
    reasoning_tokens: Math.max(0, reasoning),
    total_tokens: Math.max(0, total),
  };
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    input_tokens: a.input_tokens + b.input_tokens,
    cached_tokens: a.cached_tokens + b.cached_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
    reasoning_tokens: a.reasoning_tokens + b.reasoning_tokens,
    total_tokens: a.total_tokens + b.total_tokens,
  };
}

export function computeCostUsd(usage: TokenUsage, kind: RequestKind, tier: "standard" | "flex" = "standard"): number {
  const p = pricing();
  if (kind === "embedding") {
    return (usage.input_tokens * p.embeddingPerMillionUsd) / 1_000_000;
  }
  const cached = Math.min(usage.cached_tokens, usage.input_tokens);
  const uncached = usage.input_tokens - cached;
  const inputRate = tier === "flex" ? p.flexInputPerMillionUsd : p.inputPerMillionUsd;
  const cachedRate = tier === "flex" ? p.flexCachedInputPerMillionUsd : p.cachedInputPerMillionUsd;
  const outputRate = tier === "flex" ? p.flexOutputPerMillionUsd : p.outputPerMillionUsd;
  return (uncached * inputRate + cached * cachedRate + usage.output_tokens * outputRate) / 1_000_000;
}

export function recordCacheEvent(route: string, hit: boolean): void {
  if (hit) cacheHitsCounter.inc({ route });
  else cacheMissesCounter.inc({ route });
}

export function setQueueStats(active: number, waiting: number): void {
  activeCallsGauge.set(active);
  queueDepthGauge.set(waiting);
}

export function observeQueueWait(seconds: number): void {
  queueWaitHistogram.observe(Math.max(0, seconds));
}

export function recordQueueRejected(reason: string): void {
  queueRejectedCounter.inc({ reason });
}

export function recordLimitRejection(reason: string): void {
  limitRejectionsCounter.inc({ reason });
}

let initPromise: Promise<void> | null = null;
let dataDir = process.env.DATA_DIR || "./data";
let requestFile = join(dataDir, "requests.jsonl");
let records: RequestRecord[] = [];
let writeChain: Promise<void> = Promise.resolve();
let daily = { date: todayUTC(), cost_usd: 0, requests: 0, errors: 0, tokens: 0 };

function today(): string {
  return todayUTC();
}

function rollDay(): void {
  const date = today();
  if (daily.date !== date) {
    daily = { date, cost_usd: 0, requests: 0, errors: 0, tokens: 0 };
  }
}

function syncDailyGauges(): void {
  rollDay();
  dailyCostGauge.set(daily.cost_usd);
  dailyBudgetGauge.set(dailyBudgetUsd());
  dailyRequestsGauge.set(daily.requests);
  dailyErrorsGauge.set(daily.errors);
}

function refreshRecentGauges(): void {
  const since = Date.now() - 120_000;
  let requests = 0;
  let errors = 0;
  for (const record of records) {
    if (record.kind === "embedding") continue;
    if (Date.parse(record.ts) < since) continue;
    requests += 1;
    if (record.status === "error") errors += 1;
  }
  recentRequestsGauge.set(requests);
  recentErrorsGauge.set(errors);
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index];
}

function refreshHourGauges(): void {
  const since = Date.now() - 3_600_000;
  const recent = records.filter((record) => Date.parse(record.ts) >= since);
  let requests = 0;
  let errors = 0;
  let retries = 0;
  const durations: number[] = [];
  const tokens = { input: 0, cached_input: 0, output: 0, reasoning: 0 };
  const byRoute = new Map<string, number>();
  const byModel = new Map<string, number>();
  const tools = new Map<string, number>();
  for (const record of recent) {
    const cost = record.cost_usd || 0;
    if (cost > 0) {
      byRoute.set(record.route, (byRoute.get(record.route) || 0) + cost);
      byModel.set(record.model, (byModel.get(record.model) || 0) + cost);
    }
    if (record.kind !== "embedding") {
      requests += 1;
      if (record.status === "error") errors += 1;
      retries += record.retries || 0;
      if ((record.calls || 0) > 0) durations.push(record.duration_ms / 1000);
    }
    tokens.input += record.tokens?.input_tokens || 0;
    tokens.cached_input += record.tokens?.cached_tokens || 0;
    tokens.output += record.tokens?.output_tokens || 0;
    tokens.reasoning += record.tokens?.reasoning_tokens || 0;
    for (const tool of record.tools || []) {
      tools.set(tool.name, (tools.get(tool.name) || 0) + 1);
    }
  }
  hourRequestsGauge.set(requests);
  hourErrorRateGauge.set(requests ? errors / requests : 0);
  hourP95Gauge.set(percentile(durations, 0.95));
  hourRetriesGauge.set(retries);
  hourCostByRouteGauge.reset();
  for (const [route, value] of byRoute) hourCostByRouteGauge.set({ route }, value);
  hourCostByModelGauge.reset();
  for (const [model, value] of byModel) hourCostByModelGauge.set({ model }, value);
  hourTokensGauge.reset();
  for (const [type, value] of Object.entries(tokens)) if (value > 0) hourTokensGauge.set({ type }, value);
  hourToolCallsGauge.reset();
  for (const [tool, value] of tools) hourToolCallsGauge.set({ tool }, value);
}

function rebuildDaily(): void {
  const date = today();
  daily = { date, cost_usd: 0, requests: 0, errors: 0, tokens: 0 };
  for (const record of records) {
    if (!record.ts.startsWith(date)) continue;
    daily.cost_usd += record.cost_usd || 0;
    daily.requests += 1;
    if (record.status === "error") daily.errors += 1;
    daily.tokens += record.tokens?.total_tokens || 0;
  }
}

async function loadMetrics(): Promise<void> {
  dataDir = process.env.DATA_DIR || "./data";
  requestFile = join(dataDir, "requests.jsonl");
  await mkdir(dataDir, { recursive: true });
  try {
    const raw = await readFile(requestFile, "utf8");
    const lines = raw.split("\n").filter(Boolean).slice(-MAX_RECORDS);
    const parsed: RequestRecord[] = [];
    for (const line of lines) {
      try {
        parsed.push(JSON.parse(line) as RequestRecord);
      } catch {
        // битая строка журнала не должна ронять сервис
      }
    }
    records = parsed;
  } catch {
    records = [];
  }
  rebuildDaily();
  syncDailyGauges();
  refreshRecentGauges();
  refreshHourGauges();
}

export async function initMetrics(): Promise<void> {
  if (!initPromise) initPromise = loadMetrics();
  await initPromise;
}

function enqueuePersist(record: RequestRecord, trimmed: boolean): Promise<void> {
  writeChain = writeChain
    .then(async () => {
      if (trimmed) {
        const temporary = `${requestFile}.tmp`;
        const body = records.map((item) => JSON.stringify(item)).join("\n") + "\n";
        await writeFile(temporary, body, "utf8");
        await rename(temporary, requestFile);
      } else {
        await appendFile(requestFile, `${JSON.stringify(record)}\n`, "utf8");
      }
    })
    .catch(() => undefined);
  return writeChain;
}

export type ModelCallInput = {
  model?: string;
  usage?: unknown;
  durationMs: number;
  status?: "ok" | "error";
  retries?: number;
  error?: string;
  tier?: "standard" | "flex";
};

export class RequestTracker {
  readonly id = randomUUID();
  readonly startedAt = Date.now();
  readonly started_at = new Date(this.startedAt).toISOString();
  readonly route: string;
  readonly kind: RequestKind;
  model = "";
  tokens: TokenUsage = zeroUsage();
  cost_usd = 0;
  calls = 0;
  retries = 0;
  tools: ToolCall[] = [];
  cached = false;
  cache?: "hit" | "miss";
  tier?: "standard" | "flex" | "mixed";
  private finished = false;

  constructor(route: string, kind: RequestKind) {
    this.route = route;
    this.kind = kind;
  }

  addModelCall(call: ModelCallInput): void {
    const model = call.model || this.model || "unknown";
    this.model = model;
    const usage = normalizeUsage(call.usage);
    const status = call.status || "ok";
    const retries = Math.max(0, Math.floor(call.retries || 0));
    const tier: "standard" | "flex" = call.tier === "flex" && this.kind !== "embedding" ? "flex" : "standard";
    const cost = computeCostUsd(usage, this.kind, tier);
    const durationSeconds = Math.max(0, Number(call.durationMs) || 0) / 1000;

    this.tokens = addUsage(this.tokens, usage);
    this.cost_usd += cost;
    this.calls += 1;
    this.retries += retries;
    if (!this.tier) this.tier = tier;
    else if (this.tier !== tier) this.tier = "mixed";

    modelCalls.inc({ route: this.route, kind: this.kind, model, status });
    tierCallsCounter.inc({ route: this.route, model, tier, status });
    if (usage.input_tokens) modelTokens.inc({ route: this.route, kind: this.kind, model, type: "input" }, usage.input_tokens);
    if (usage.cached_tokens) modelTokens.inc({ route: this.route, kind: this.kind, model, type: "cached_input" }, usage.cached_tokens);
    if (usage.output_tokens) modelTokens.inc({ route: this.route, kind: this.kind, model, type: "output" }, usage.output_tokens);
    if (usage.reasoning_tokens) modelTokens.inc({ route: this.route, kind: this.kind, model, type: "reasoning" }, usage.reasoning_tokens);
    if (cost > 0) modelCost.inc({ route: this.route, kind: this.kind, model }, cost);
    modelLatency.observe({ route: this.route, kind: this.kind, model, status }, durationSeconds);
    if (retries > 0) modelRetries.inc({ route: this.route, kind: this.kind, model }, retries);

    rollDay();
    daily.cost_usd += cost;
    daily.tokens += usage.total_tokens;
    syncDailyGauges();
  }

  addToolCall(name: string, status: ToolCall["status"] = "ok", error?: string): void {
    const item: ToolCall = { name, status };
    if (error) item.error = String(error).slice(0, 160);
    this.tools.push(item);
    toolCalls.inc({ tool: name, status });
  }

  async finish(
    status: "ok" | "error",
    options: { httpStatus?: number; error?: string; cached?: boolean; cache?: "hit" | "miss" } = {},
  ): Promise<RequestRecord> {
    if (this.finished) {
      const existing = records.find((item) => item.id === this.id);
      if (existing) return existing;
    }
    this.finished = true;
    this.cached = options.cached !== undefined ? Boolean(options.cached) : options.cache === "hit";
    if (options.cache) this.cache = options.cache;
    rollDay();
    daily.requests += 1;
    if (status === "error") daily.errors += 1;
    syncDailyGauges();

    const record: RequestRecord = {
      id: this.id,
      ts: new Date().toISOString(),
      started_at: this.started_at,
      route: this.route,
      kind: this.kind,
      model: this.model || "none",
      status,
      http_status: options.httpStatus ?? null,
      duration_ms: Date.now() - this.startedAt,
      tokens: this.tokens,
      cost_usd: this.cost_usd,
      calls: this.calls,
      retries: this.retries,
      tools: this.tools,
      cached: this.cached,
      ...(this.cache ? { cache: this.cache } : {}),
      ...(this.tier ? { tier: this.tier } : {}),
    };
    if (options.error) record.error = String(options.error).slice(0, 200);

    requestsCounter.inc({ route: this.route, kind: this.kind, status });
    requestDuration.observe({ route: this.route, status }, record.duration_ms / 1000);

    records.push(record);
    const trimmed = records.length > MAX_RECORDS;
    if (trimmed) records = records.slice(-KEEP_RECORDS);
    refreshRecentGauges();
    refreshHourGauges();
    await enqueuePersist(record, trimmed);
    return record;
  }
}

export async function startRequest(route: string, kind: RequestKind): Promise<RequestTracker> {
  await initMetrics();
  return new RequestTracker(route, kind);
}

export async function recordEmbeddingCall(input: {
  model?: string;
  usage?: unknown;
  durationMs: number;
  status: "ok" | "error";
  retries?: number;
  error?: string;
}): Promise<void> {
  const tracker = await startRequest("/internal/embeddings", "embedding");
  tracker.addModelCall({
    model: input.model || "text-embedding-3-small",
    usage: input.usage,
    durationMs: input.durationMs,
    status: input.status,
    retries: input.retries,
    error: input.error,
  });
  await tracker.finish(input.status, { error: input.error });
}

export type RequestQuery = {
  minutes?: number;
  limit?: number;
  sort?: "cost" | "duration" | "recent";
  onlyErrors?: boolean;
  includeEmbeddings?: boolean;
};

export async function getRequests(query: RequestQuery = {}): Promise<RequestRecord[]> {
  await initMetrics();
  const since = Date.now() - Math.max(1, query.minutes ?? 60) * 60_000;
  let list = records.filter((item) => Date.parse(item.ts) >= since);
  if (query.onlyErrors) list = list.filter((item) => item.status === "error");
  if (query.includeEmbeddings === false) list = list.filter((item) => item.kind !== "embedding");
  const sort = query.sort || "recent";
  if (sort === "cost") list.sort((a, b) => b.cost_usd - a.cost_usd || b.duration_ms - a.duration_ms);
  else if (sort === "duration") list.sort((a, b) => b.duration_ms - a.duration_ms || b.cost_usd - a.cost_usd);
  else list.sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts));
  const limit = Math.max(1, Math.min(100, Math.floor(query.limit ?? 10)));
  return list.slice(0, limit).map((item) => ({ ...item, tokens: { ...item.tokens }, tools: item.tools.map((tool) => ({ ...tool })) }));
}

export async function getRecords(minutes = 60, includeEmbeddings = true): Promise<RequestRecord[]> {
  await initMetrics();
  const since = Date.now() - Math.max(1, minutes) * 60_000;
  return records.filter(
    (item) => Date.parse(item.ts) >= since && (includeEmbeddings || item.kind !== "embedding"),
  );
}

export async function getDailyTotals(): Promise<{
  date: string;
  cost_usd: number;
  budget_usd: number;
  remaining_budget_usd: number;
  requests: number;
  errors: number;
  tokens: number;
}> {
  await initMetrics();
  rollDay();
  const budget = dailyBudgetUsd();
  return {
    date: daily.date,
    cost_usd: daily.cost_usd,
    budget_usd: budget,
    remaining_budget_usd: Math.max(0, budget - daily.cost_usd),
    requests: daily.requests,
    errors: daily.errors,
    tokens: daily.tokens,
  };
}

export async function renderMetrics(): Promise<{ contentType: string; body: string }> {
  await initMetrics();
  syncDailyGauges();
  refreshRecentGauges();
  refreshHourGauges();
  return { contentType: register.contentType, body: await register.metrics() };
}

export function metricsRegistry(): Registry {
  return register;
}
