import { getDailyTotals, getRecords, PRICING_SOURCE, type RequestRecord } from "../metrics.js";
import { promScalar, prometheusUrl } from "./prometheus.js";

export type SummaryRecord = {
  id: string;
  ts: string;
  route: string;
  kind: string;
  model: string;
  status: "ok" | "error";
  http_status: number | null;
  duration_ms: number;
  cost_usd: number;
  tokens: { input: number; cached_input: number; output: number; total: number };
  calls: number;
  retries: number;
  tools: Array<{ name: string; status: string; error?: string }>;
  error?: string;
};

export type OpsSummary = {
  generated_at: string;
  period_minutes: number;
  requests: number;
  errors: number;
  error_rate: number;
  error_rate_percent: number;
  retries: number;
  cost_usd: number;
  tokens: {
    input_tokens: number;
    cached_tokens: number;
    output_tokens: number;
    reasoning_tokens: number;
    total_tokens: number;
  };
  tool_calls: Record<string, number>;
  tool_errors: Record<string, number>;
  embedding_calls: number;
  cache_hits: number;
  cache_misses: number;
  cache_hit_rate: number;
  tiers: Record<string, number>;
  daily: {
    date: string;
    cost_usd: number;
    budget_usd: number;
    remaining_budget_usd: number;
    requests: number;
    errors: number;
    over_budget: boolean;
  };
  monitoring: {
    source: "journal" | "journal+prometheus";
    prometheus_configured: boolean;
    up: boolean | null;
    p95_latency_seconds: number;
  };
  most_expensive: SummaryRecord[];
  slowest: SummaryRecord[];
  pricing_source: string;
};

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index];
}

function compact(record: RequestRecord): SummaryRecord {
  return {
    id: record.id,
    ts: record.ts,
    route: record.route,
    kind: record.kind,
    model: record.model,
    status: record.status,
    http_status: record.http_status ?? null,
    duration_ms: record.duration_ms,
    cost_usd: round6(record.cost_usd || 0),
    tokens: {
      input: record.tokens?.input_tokens || 0,
      cached_input: record.tokens?.cached_tokens || 0,
      output: record.tokens?.output_tokens || 0,
      total: record.tokens?.total_tokens || 0,
    },
    calls: record.calls || 0,
    retries: record.retries || 0,
    tools: (record.tools || []).map((tool) => ({
      name: tool.name,
      status: tool.status,
      ...(tool.error ? { error: tool.error } : {}),
    })),
    ...(record.error ? { error: record.error } : {}),
  };
}

export async function buildSummary(minutes = 60): Promise<OpsSummary> {
  const period = Math.max(1, Math.min(10080, Math.floor(minutes || 60)));
  const records = await getRecords(period);
  const daily = await getDailyTotals();

  let cost = 0;
  let errors = 0;
  let retries = 0;
  let embeddingCalls = 0;
  let requestCount = 0;
  let cacheHits = 0;
  let cacheMisses = 0;
  const tiers: Record<string, number> = {};
  const tokens = {
    input_tokens: 0,
    cached_tokens: 0,
    output_tokens: 0,
    reasoning_tokens: 0,
    total_tokens: 0,
  };
  const toolCounts: Record<string, number> = {};
  const toolErrors: Record<string, number> = {};
  for (const record of records) {
    if (record.kind === "embedding") {
      embeddingCalls += 1;
    } else {
      requestCount += 1;
      if (record.status === "error") errors += 1;
      retries += record.retries || 0;
      if (record.cache === "hit") cacheHits += 1;
      if (record.cache === "miss") cacheMisses += 1;
      if (record.tier) tiers[record.tier] = (tiers[record.tier] || 0) + 1;
    }
    cost += record.cost_usd || 0;
    tokens.input_tokens += record.tokens?.input_tokens || 0;
    tokens.cached_tokens += record.tokens?.cached_tokens || 0;
    tokens.output_tokens += record.tokens?.output_tokens || 0;
    tokens.reasoning_tokens += record.tokens?.reasoning_tokens || 0;
    tokens.total_tokens += record.tokens?.total_tokens || 0;
    for (const tool of record.tools || []) {
      toolCounts[tool.name] = (toolCounts[tool.name] || 0) + 1;
      if (tool.status === "error") toolErrors[tool.name] = (toolErrors[tool.name] || 0) + 1;
    }
  }

  const requestRecords = records.filter((record) => record.kind !== "embedding");
  const mostExpensive = [...requestRecords]
    .sort((a, b) => b.cost_usd - a.cost_usd || b.duration_ms - a.duration_ms)
    .slice(0, 5)
    .map(compact);
  const slowest = [...requestRecords]
    .sort((a, b) => b.duration_ms - a.duration_ms || b.cost_usd - a.cost_usd)
    .slice(0, 5)
    .map(compact);

  const durations = requestRecords.filter((record) => record.calls > 0).map((record) => record.duration_ms / 1000);
  let p95 = percentile(durations, 0.95);
  let source: OpsSummary["monitoring"]["source"] = "journal";
  let up: boolean | null = null;
  const promConfigured = Boolean(prometheusUrl());
  if (promConfigured) {
    const [upValue, p95Value] = await Promise.all([
      promScalar('max(up{job="tezis-api"})'),
      promScalar(
        `histogram_quantile(0.95, sum by (le) (increase(tezis_model_latency_seconds_bucket{kind!="embedding"}[${period}m])))`,
      ),
    ]);
    if (upValue !== null || p95Value !== null) source = "journal+prometheus";
    if (upValue !== null) up = upValue >= 1;
    if (p95Value !== null && p95Value > 0) p95 = p95Value;
  }

  const errorRate = requestCount ? errors / requestCount : 0;
  return {
    generated_at: new Date().toISOString(),
    period_minutes: period,
    requests: requestCount,
    errors,
    error_rate: round6(errorRate),
    error_rate_percent: Math.round(errorRate * 1000) / 10,
    retries,
    cost_usd: round6(cost),
    tokens,
    tool_calls: toolCounts,
    tool_errors: toolErrors,
    embedding_calls: embeddingCalls,
    cache_hits: cacheHits,
    cache_misses: cacheMisses,
    cache_hit_rate: cacheHits + cacheMisses ? round6(cacheHits / (cacheHits + cacheMisses)) : 0,
    tiers,
    daily: {
      date: daily.date,
      cost_usd: round6(daily.cost_usd),
      budget_usd: daily.budget_usd,
      remaining_budget_usd: round6(daily.remaining_budget_usd),
      requests: daily.requests,
      errors: daily.errors,
      over_budget: daily.cost_usd > daily.budget_usd,
    },
    monitoring: {
      source,
      prometheus_configured: promConfigured,
      up,
      p95_latency_seconds: Math.round(p95 * 1000) / 1000,
    },
    most_expensive: mostExpensive,
    slowest,
    pricing_source: PRICING_SOURCE,
  };
}

function formatRequestLine(record: SummaryRecord): string {
  const tools = record.tools.length
    ? ` · инструменты: ${record.tools.map((tool) => `${tool.name}:${tool.status}`).join(", ")}`
    : "";
  const error = record.error ? ` · ${record.error.slice(0, 100)}` : "";
  return `${record.route} ${record.status} · $${record.cost_usd.toFixed(6)} · ${(record.duration_ms / 1000).toFixed(1)} с · ${record.tokens.total} ток.${tools}${error}`;
}

export function formatSummary(summary: OpsSummary, title = "Сводка"): string {
  const toolText = Object.entries(summary.tool_calls)
    .map(([name, count]) => `${name} ${count}`)
    .join(", ") || "нет";
  const expensive = summary.most_expensive.length
    ? summary.most_expensive.slice(0, 3).map((item) => `• ${formatRequestLine(item)}`)
    : ["• нет запросов за период"];
  const slow = summary.slowest.length
    ? summary.slowest.slice(0, 3).map((item) => `• ${formatRequestLine(item)}`)
    : ["• нет запросов за период"];
  const monitoring = summary.monitoring.prometheus_configured
    ? `Prometheus: ${summary.monitoring.source}, up=${summary.monitoring.up === null ? "н/д" : summary.monitoring.up ? "да" : "нет"}, p95 ${summary.monitoring.p95_latency_seconds} с`
    : "Prometheus не настроен, источник — журнал запросов";
  const lines = [
    `Тезис · ${title} за ${summary.period_minutes} мин`,
    `Время: ${summary.generated_at.replace("T", " ").slice(0, 16)} UTC`,
    `Расход: $${summary.cost_usd.toFixed(6)} · бюджет дня $${summary.daily.budget_usd.toFixed(2)} (использовано $${summary.daily.cost_usd.toFixed(6)})`,
    `Запросы: ${summary.requests} · ошибки: ${summary.errors} (${summary.error_rate_percent}%) · повторы: ${summary.retries}`,
    `Токены: вход ${summary.tokens.input_tokens} (кэш ${summary.tokens.cached_tokens}), выход ${summary.tokens.output_tokens}, всего ${summary.tokens.total_tokens}`,
    `Инструменты: ${toolText}`,
    `Кэш: попаданий ${summary.cache_hits}, промахов ${summary.cache_misses} (${Math.round(summary.cache_hit_rate * 100)}%)`,
    `Время ответа p95: ${summary.monitoring.p95_latency_seconds} с`,
    "Самые дорогие:",
    ...expensive,
    "Самые медленные:",
    ...slow,
    monitoring,
    summary.daily.over_budget ? "⚠️ Бюджет превышен!" : "Бюджет в норме",
  ];
  const text = lines.join("\n");
  return text.length > 3900 ? `${text.slice(0, 3890)}…` : text;
}
