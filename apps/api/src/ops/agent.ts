import { postOpenAI } from "../model-http.js";
import { consumePaidCall } from "../usage.js";
import {
  getRequests,
  RequestTracker,
  zeroUsage,
  type RequestRecord,
} from "../metrics.js";
import { promQuery, prometheusUrl } from "./prometheus.js";
import { buildSummary } from "./summary.js";

const MOCK = process.env.MOCK_AI === "1";
const MODEL = process.env.OPENAI_MODEL || "gpt-6-luna";
const DAILY_LIMIT = Number(process.env.DAILY_PAID_LIMIT || 5);
const MAX_STEPS = 4;
type Item = Record<string, unknown>;

export const OPS_TOOL_DEFS = [
  {
    type: "function",
    name: "get_summary",
    description:
      "Сводка состояния сервиса за период: расход, токены, ошибки, доля ошибок, повторы, инструменты, самые дорогие и медленные запросы, бюджет.",
    parameters: {
      type: "object",
      properties: {
        minutes: { type: "integer", description: "Период в минутах, по умолчанию 60" },
      },
    },
  },
  {
    type: "function",
    name: "prom_query",
    description:
      "Запрос PromQL к API Prometheus. Возвращает до 25 сэмплов {metric, value}. Используй для проверки метрик, доли ошибок, p95, up и бюджета.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "PromQL-запрос" },
      },
      required: ["query"],
    },
  },
  {
    type: "function",
    name: "list_requests",
    description:
      "Список последних запросов с токенами, стоимостью, временем, инструментами, повторами и ошибками. Можно фильтровать только ошибки и сортировать.",
    parameters: {
      type: "object",
      properties: {
        minutes: { type: "integer", description: "Период в минутах, 1..10080" },
        sort: { type: "string", enum: ["cost", "duration", "recent"] },
        limit: { type: "integer", description: "1..20" },
        only_errors: { type: "boolean" },
      },
    },
  },
];

const INSTRUCTIONS = [
  "Ты агент-наблюдатель сервиса «Тезис» — библиотеки конспектов с AI-помощником.",
  "Отвечай по-русски, кратко и только по данным инструментов. Не выдумывай числа, id и причины.",
  "Сначала вызови get_summary за нужный период; если нужны детали, вызывай prom_query и list_requests.",
  "При вопросе об ошибках обязательно проверь get_summary и list_requests с only_errors=true; укажи долю ошибок, маршрут, статус и текст ошибки.",
  "Для бюджета используй дневной расход, бюджет и метрику tezis_daily_cost_usd / tezis_daily_budget_usd.",
  "Если инструмент вернул ok:false, сообщи об ошибке инструмента и не придумывай результат.",
  "Не раскрывай секреты и токены.",
].join(" ");

function textValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function defaultModel(): string {
  return MOCK ? "mock" : MODEL;
}

function compactRecord(record: RequestRecord) {
  return {
    id: record.id,
    ts: record.ts,
    route: record.route,
    kind: record.kind,
    model: record.model,
    status: record.status,
    http_status: record.http_status ?? null,
    duration_ms: record.duration_ms,
    cost_usd: Math.round((record.cost_usd || 0) * 1_000_000) / 1_000_000,
    tokens: {
      input: record.tokens?.input_tokens || 0,
      cached_input: record.tokens?.cached_tokens || 0,
      output: record.tokens?.output_tokens || 0,
      total: record.tokens?.total_tokens || 0,
    },
    calls: record.calls || 0,
    retries: record.retries || 0,
    tools: record.tools || [],
    ...(record.error ? { error: record.error } : {}),
  };
}

export async function executeOpsTool(
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  try {
    if (name === "prom_query") {
      const query = textValue(args.query).trim();
      if (!query) return { ok: false, error: "Поле query обязательно." };
      if (!prometheusUrl()) return { ok: false, error: "PROMETHEUS_URL не настроен." };
      return (await promQuery(query)) as unknown as Record<string, unknown>;
    }
    if (name === "get_summary") {
      const minutes = Math.max(1, Math.min(10080, Number(args.minutes) || 60));
      return { ok: true, summary: await buildSummary(minutes) };
    }
    if (name === "list_requests") {
      const minutes = Math.max(1, Math.min(10080, Number(args.minutes) || 60));
      const limit = Math.max(1, Math.min(20, Number(args.limit) || 5));
      const sort = args.sort === "duration" || args.sort === "cost" ? args.sort : "recent";
      const rows = await getRequests({
        minutes,
        limit,
        sort,
        onlyErrors: Boolean(args.only_errors),
        includeEmbeddings: false,
      });
      return { ok: true, minutes, sort, only_errors: Boolean(args.only_errors), items: rows.map(compactRecord) };
    }
    return { ok: false, error: "unknown_tool" };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message.slice(0, 180) : "tool_error" };
  }
}

function mockToolCall(name: string, args: Record<string, unknown>, seq: number) {
  const callId = `ops_mock_${seq}_${Date.now()}`;
  return {
    kind: "tool" as const,
    name,
    args,
    call_id: callId,
    item: {
      type: "function_call",
      call_id: callId,
      name,
      arguments: JSON.stringify(args),
    },
  };
}

function mockOpsTurn(input: Item[]) {
  const last = input[input.length - 1];
  if (last?.type === "function_call_output") {
    let output: Record<string, any> = {};
    try {
      output = JSON.parse(String(last.output));
    } catch {
      output = {};
    }
    const call = [...input].reverse().find((item) => item.type === "function_call");
    const name = String(call?.name || "");
    if (name === "get_summary" && output.ok && output.summary) {
      const s = output.summary;
      const top = s.most_expensive?.[0];
      const slow = s.slowest?.[0];
      const parts = [
        `За ${s.period_minutes} мин: запросов ${s.requests}, ошибок ${s.errors} (${s.error_rate_percent}%), повторов ${s.retries}, расход $${Number(s.cost_usd).toFixed(6)}.`,
      ];
      if (top) parts.push(`Самый дорогой: ${top.route} $${Number(top.cost_usd).toFixed(6)} за ${(top.duration_ms / 1000).toFixed(1)} с.`);
      if (slow) parts.push(`Самый медленный: ${slow.route} ${(slow.duration_ms / 1000).toFixed(1)} с.`);
      if (s.errors > 0) parts.push("Есть ошибки — проверь список ошибочных запросов.");
      return { kind: "text" as const, text: parts.join(" ") };
    }
    if (name === "list_requests" && output.ok) {
      const rows = Array.isArray(output.items) ? output.items : [];
      if (!rows.length) return { kind: "text" as const, text: "За период подходящих запросов нет." };
      const lines = rows.slice(0, 3).map((row: any) => {
        const tools = Array.isArray(row.tools) && row.tools.length
          ? `, инструменты: ${row.tools.map((t: any) => `${t.name}:${t.status}`).join(", ")}`
          : "";
        const err = row.error ? `, ошибка: ${String(row.error).slice(0, 120)}` : "";
        return `${row.route} ${row.status} (${(row.duration_ms / 1000).toFixed(1)} с, $${Number(row.cost_usd).toFixed(6)}${tools}${err})`;
      });
      return { kind: "text" as const, text: `Нашла ${rows.length} запрос(ов): ${lines.join("; ")}.` };
    }
    if (name === "prom_query" && output.ok) {
      const samples = Array.isArray(output.samples) ? output.samples : [];
      if (!samples.length) return { kind: "text" as const, text: "Prometheus не вернул значений по этому запросу." };
      return {
        kind: "text" as const,
        text: `Prometheus: ${samples.slice(0, 3).map((s: any) => `${JSON.stringify(s.metric)} = ${s.value}`).join("; ")}.`,
      };
    }
    if (!output.ok) {
      return { kind: "text" as const, text: `Инструмент вернул ошибку: ${String(output.error || "неизвестно")}.` };
    }
    return { kind: "text" as const, text: "Инструмент выполнен." };
  }
  const question = textValue([...input].reverse().find((item) => item.role === "user")?.content).toLowerCase();
  if (question.includes("медлен")) return mockToolCall("list_requests", { minutes: 60, sort: "duration", limit: 5 }, input.length);
  if (question.includes("дорог")) return mockToolCall("list_requests", { minutes: 60, sort: "cost", limit: 5 }, input.length);
  if (question.includes("ошиб") || question.includes("слом")) {
    return mockToolCall("list_requests", { minutes: 60, sort: "recent", limit: 5, only_errors: true }, input.length);
  }
  if (question.includes("prom")) {
    return mockToolCall("prom_query", { query: 'max(up{job="tezis-api"})' }, input.length);
  }
  return mockToolCall("get_summary", { minutes: 60 }, input.length);
}

async function opsModelTurn(input: Item[], tracker: RequestTracker) {
  if (MOCK) {
    const started = Date.now();
    const turn = mockOpsTurn(input);
    tracker.addModelCall({ model: "mock", usage: zeroUsage(), durationMs: Date.now() - started, status: "ok" });
    return turn;
  }
  if (!process.env.OPENAI_API_KEY) {
    const error = "Модель не настроена: нет OPENAI_API_KEY.";
    tracker.addModelCall({ model: MODEL, usage: zeroUsage(), durationMs: 0, status: "error", error });
    throw new Error(error);
  }
  if (!(await consumePaidCall(DAILY_LIMIT))) {
    const error = `Дневной лимит демо: ${DAILY_LIMIT} платных вызовов в сутки.`;
    tracker.addModelCall({ model: MODEL, usage: zeroUsage(), durationMs: 0, status: "error", error });
    throw new Error(error);
  }
  const result = await postOpenAI(
    "/responses",
    {
      model: MODEL,
      instructions: INSTRUCTIONS,
      input,
      tools: OPS_TOOL_DEFS,
      tool_choice: "auto",
      reasoning: { effort: "low" },
      max_output_tokens: 700,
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
    output?: Array<Record<string, unknown>>;
    output_text?: string;
    usage?: unknown;
  };
  const output = Array.isArray(payload.output) ? payload.output : [];
  const call = output.find((item) => item.type === "function_call");
  tracker.addModelCall({
    model: MODEL,
    usage: payload.usage,
    durationMs: result.durationMs,
    status: "ok",
    retries: result.retries,
  });
  if (call) {
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(String(call.arguments || "{}"));
    } catch {
      args = {};
    }
    return {
      kind: "tool" as const,
      item: call,
      name: String(call.name),
      args,
      call_id: String(call.call_id),
    };
  }
  const text =
    payload.output_text ||
    output
      .flatMap((item) => (Array.isArray(item.content) ? item.content : []))
      .filter((part: any) => part?.type === "output_text" && typeof part.text === "string")
      .map((part: any) => part.text)
      .join("");
  return { kind: "text" as const, text: text.trim() || "Не удалось сформировать ответ наблюдателя." };
}

export type OpsAskResult = {
  status: "answer" | "error";
  answer: string;
  tool_calls: Array<{ name: string; args: Record<string, unknown>; ok: boolean; error?: string }>;
};

export async function opsAsk(question: string, tracker: RequestTracker): Promise<OpsAskResult> {
  if (typeof question !== "string" || !question.trim() || question.length > 1000) {
    return { status: "error", answer: "Вопрос должен быть от 1 до 1000 символов.", tool_calls: [] };
  }
  const input: Item[] = [{ role: "user", content: question.trim() }];
  const toolCalls: OpsAskResult["tool_calls"] = [];
  for (let step = 0; step < MAX_STEPS; step += 1) {
    let turn;
    try {
      turn = await opsModelTurn(input, tracker);
    } catch (error) {
      return {
        status: "error",
        answer: error instanceof Error ? error.message : "Ошибка модели.",
        tool_calls: toolCalls,
      };
    }
    if (turn.kind === "text") {
      return { status: "answer", answer: turn.text, tool_calls: toolCalls };
    }
    input.push(turn.item);
    const result = await executeOpsTool(turn.name, turn.args);
    const ok = Boolean(result.ok);
    toolCalls.push({
      name: turn.name,
      args: turn.args,
      ok,
      ...(ok ? {} : { error: String(result.error || "tool_error") }),
    });
    tracker.addToolCall(turn.name, ok ? "ok" : "error", ok ? undefined : String(result.error || "tool_error"));
    input.push({ type: "function_call_output", call_id: turn.call_id, output: JSON.stringify(result) });
  }
  return { status: "error", answer: "Слишком много шагов инструментов наблюдателя.", tool_calls: toolCalls };
}

export { defaultModel };
