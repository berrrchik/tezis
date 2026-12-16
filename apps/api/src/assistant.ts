import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { TOOL_DEFS, MUTATING, executeTool, previewTool } from "./tools.js";
import { consumePaidCall } from "./usage.js";
import { postOpenAI } from "./model-http.js";
import { RequestTracker, zeroUsage } from "./metrics.js";

const DATA_DIR = process.env.DATA_DIR || "./data";
const FILE = join(DATA_DIR, "assistant.json");
const MOCK = process.env.MOCK_AI === "1";
const MODEL = process.env.OPENAI_MODEL || "gpt-6-luna";
const DAILY_LIMIT = Number(process.env.DAILY_PAID_LIMIT || 5);
const TTL_MS = Number(process.env.PENDING_TTL_MS || 5 * 60 * 1000);
const MAX_STEPS = 6;

type Item = Record<string, unknown>;
type ToolCallLog = { name: string; args?: unknown; ok?: boolean; error?: string; preview?: string };
type Pending = {
  id: string;
  conversation_id: string;
  name: string;
  args: Record<string, unknown>;
  call_id: string;
  preview: string;
  input: Item[];
  tool_calls: ToolCallLog[];
  sources: Array<{ id: string; title: string }>;
  expires_at: number;
};
type State = { conversations: Record<string, Item[]>; pending: Record<string, Pending> };

let state: State = { conversations: {}, pending: {} };
let ready = false;

const INSTRUCTIONS = [
  "Ты AI-помощник внутри сервиса «Тезис» — библиотеки сохранённых конспектов.",
  "Отвечай по-русски, кратко и по делу. Используй только инструменты и их результаты.",
  "Сама выбирай инструмент и аргументы. Не выдумывай id, заголовки и числа.",
  "Для поиска используй search_briefs (RAG), для перечисления — list_briefs, для подсчёта — count_briefs.",
  "Если инструмент вернул ok:false, сообщи пользователю об ошибке и не придумывай результат.",
  "Если данных не хватает (например, не указан конспект), задай уточняющий вопрос.",
  "Изменяющие инструменты create_brief, update_brief, delete_brief требуют подтверждения пользователя.",
  "Если пользователь явно просит изменить, создать или удалить конспект и параметры понятны, сразу вызывай нужный изменяющий инструмент: подтверждение запросит интерфейс. Не спрашивай подтверждение текстом вместо вызова инструмента.",
  "В ответе указывай id конспектов, на которые опираешься.",
].join(" ");

async function load(): Promise<void> {
  if (ready) return;
  ready = true;
  try {
    await mkdir(DATA_DIR, { recursive: true });
    state = JSON.parse(await readFile(FILE, "utf8")) as State;
    if (!state.conversations) state.conversations = {};
    if (!state.pending) state.pending = {};
  } catch {
    state = { conversations: {}, pending: {} };
  }
}

async function persist(): Promise<void> {
  const tmp = `${FILE}.tmp`;
  await writeFile(tmp, JSON.stringify(state), "utf8");
  await rename(tmp, FILE);
}

function userText(input: Item[]): string {
  const last = [...input].reverse().find((item) => item.role === "user");
  return typeof last?.content === "string" ? last.content : "";
}

function mockCall(name: string, args: Record<string, unknown>, seq: number) {
  return {
    kind: "tool" as const,
    name,
    args,
    call_id: `mock_${seq}_${Date.now()}`,
    item: {
      type: "function_call",
      call_id: `mock_${seq}_${Date.now()}`,
      name,
      arguments: JSON.stringify(args),
    },
  };
}

function mockTurn(input: Item[]) {
  const message = userText(input).toLowerCase();
  const last = input[input.length - 1];
  if (last?.type === "function_call_output") {
    let output: Record<string, unknown> = {};
    try {
      output = JSON.parse(String(last.output));
    } catch {
      output = {};
    }
    const call = [...input].reverse().find((item) => item.type === "function_call");
    const name = String(call?.name || "");
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(String(call?.arguments || "{}"));
    } catch {
      args = {};
    }
    if (name === "search_briefs") {
      const items = Array.isArray(output.items) ? (output.items as Array<Record<string, unknown>>) : [];
      if (message.includes("переимен") && items.length) {
        return mockCall("update_brief", { id: String(items[0].id), title: "Гибридный поиск" }, input.length);
      }
      if (!items.length) return { kind: "text" as const, text: "Ничего не нашёл по этому запросу." };
      return {
        kind: "text" as const,
        text: `Нашёл: ${items.map((item) => `${item.id} — ${item.title}`).join("; ")}.`,
      };
    }
    if (name === "update_brief") {
      if (output.ok) return { kind: "text" as const, text: `Готово: конспект ${args.id} переименован в «${args.title}».` };
      return { kind: "text" as const, text: `Не удалось изменить конспект: ${output.error}.` };
    }
    if (name === "count_briefs") {
      return { kind: "text" as const, text: `Всего сохранённых конспектов: ${output.count}.` };
    }
    if (name === "get_brief") {
      if (!output.ok) {
        return { kind: "text" as const, text: `Не удалось показать конспект ${args.id}: инструмент вернул ошибку ${output.error}.` };
      }
      const brief = output.brief as Record<string, unknown>;
      return { kind: "text" as const, text: `Конспект ${brief.id} «${brief.title}»: ${brief.summary}` };
    }
    return { kind: "text" as const, text: "Инструмент выполнен." };
  }
  if (message.includes("сколько всего")) return mockCall("count_briefs", {}, 1);
  if (message.includes("missing-123")) return mockCall("get_brief", { id: "missing-123" }, 1);
  if (message.includes("переимен") && message.includes("rag")) return mockCall("search_briefs", { query: "RAG" }, 1);
  if (message.includes("переименуй конспект")) {
    return {
      kind: "text" as const,
      text: "Уточните, пожалуйста, какой именно конспект переименовать: название или id.",
    };
  }
  return { kind: "text" as const, text: "Уточните, пожалуйста, что найти или изменить в библиотеке конспектов." };
}

async function modelTurn(input: Item[], tracker: RequestTracker) {
  if (MOCK) {
    const started = Date.now();
    const turn = mockTurn(input);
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
      tools: TOOL_DEFS,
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
  return { kind: "text" as const, text: text.trim() || "Не удалось сформировать ответ." };
}

function collectSources(name: string, result: Record<string, unknown>, sources: Array<{ id: string; title: string }>) {
  const add = (id: unknown, title: unknown) => {
    if (typeof id === "string" && typeof title === "string" && !sources.some((s) => s.id === id)) {
      sources.push({ id, title });
    }
  };
  if (name === "search_briefs" && Array.isArray(result.items)) {
    for (const item of result.items as Array<Record<string, unknown>>) add(item.id, item.title);
  }
  if ((name === "get_brief" || name === "create_brief" || name === "update_brief") && result.brief) {
    const brief = result.brief as Record<string, unknown>;
    add(brief.id, brief.title);
  }
  if (name === "list_briefs" && Array.isArray(result.items)) {
    for (const item of result.items as Array<Record<string, unknown>>) add(item.id, item.title);
  }
}

async function runLoop(
  input: Item[],
  conversationId: string,
  toolCalls: ToolCallLog[],
  sources: Array<{ id: string; title: string }>,
  tracker: RequestTracker,
) {
  for (let step = 0; step < MAX_STEPS; step += 1) {
    let turn;
    try {
      turn = await modelTurn(input, tracker);
    } catch (error) {
      return {
        conversation_id: conversationId,
        status: "error",
        answer: error instanceof Error ? error.message : "Ошибка модели.",
        tool_calls: toolCalls,
        sources,
      };
    }
    if (turn.kind === "text") {
      input.push({ role: "assistant", content: turn.text });
      state.conversations[conversationId] = input.slice(-40);
      await persist();
      return { conversation_id: conversationId, status: "answer", answer: turn.text, tool_calls: toolCalls, sources };
    }
    input.push(turn.item);
    if (MUTATING.has(turn.name)) {
      const pendingId = randomUUID();
      const preview = previewTool(turn.name, turn.args);
      toolCalls.push({ name: turn.name, args: turn.args, preview });
      tracker.addToolCall(turn.name, "pending");
      const pending: Pending = {
        id: pendingId,
        conversation_id: conversationId,
        name: turn.name,
        args: turn.args,
        call_id: turn.call_id,
        preview,
        input: [...input],
        tool_calls: toolCalls,
        sources,
        expires_at: Date.now() + TTL_MS,
      };
      state.pending[pendingId] = pending;
      await persist();
      return {
        conversation_id: conversationId,
        status: "confirmation_required",
        answer: `Нужно подтверждение: ${preview}`,
        pending: { id: pendingId, tool: turn.name, preview, expires_in_sec: 300 },
        tool_calls: toolCalls,
        sources,
      };
    }
    const result = await executeTool(turn.name, turn.args);
    input.push({ type: "function_call_output", call_id: turn.call_id, output: JSON.stringify(result) });
    toolCalls.push({ name: turn.name, args: turn.args, ok: Boolean(result.ok), error: result.ok ? undefined : String(result.error) });
    tracker.addToolCall(turn.name, result.ok ? "ok" : "error", result.ok ? undefined : String(result.error));
    collectSources(turn.name, result as Record<string, unknown>, sources);
  }
  return {
    conversation_id: conversationId,
    status: "error",
    answer: "Слишком много шагов инструментов.",
    tool_calls: toolCalls,
    sources,
  };
}

export async function assistantChat(message: string, conversationId: string | undefined, tracker: RequestTracker) {
  await load();
  if (typeof message !== "string" || !message.trim() || message.length > 2000) {
    return { status: "error", answer: "Сообщение должно быть от 1 до 2000 символов." };
  }
  const id = conversationId || randomUUID();
  const input: Item[] = [...(state.conversations[id] || [])];
  input.push({ role: "user", content: message.trim() });
  return runLoop(input, id, [], [], tracker);
}

export async function assistantConfirm(pendingId: string, approve: boolean, tracker: RequestTracker) {
  await load();
  const pending = state.pending[pendingId];
  if (!pending) return { status: "error", answer: "Подтверждение не найдено или уже использовано." };
  delete state.pending[pendingId];
  if (Date.now() > pending.expires_at) {
    await persist();
    return { status: "expired", answer: "Время подтверждения истекло, данные не изменены." };
  }
  if (!approve) {
    await persist();
    return { status: "cancelled", answer: "Действие отменено, данные не изменены.", tool_calls: pending.tool_calls, sources: pending.sources };
  }
  const result = await executeTool(pending.name, pending.args);
  tracker.addToolCall(pending.name, result.ok ? "ok" : "error", result.ok ? undefined : String(result.error));
  const input = [...pending.input, { type: "function_call_output", call_id: pending.call_id, output: JSON.stringify(result) }];
  const toolCalls = [...pending.tool_calls, {
    name: pending.name,
    args: pending.args,
    ok: Boolean(result.ok),
    error: result.ok ? undefined : String(result.error),
  }];
  const sources = [...pending.sources];
  collectSources(pending.name, result as Record<string, unknown>, sources);
  if (!result.ok) {
    const answer = `Не удалось выполнить ${pending.name}: ${result.error}. Данные не изменены.`;
    state.conversations[pending.conversation_id] = [...input, { role: "assistant", content: answer }].slice(-40);
    await persist();
    return { conversation_id: pending.conversation_id, status: "error", answer, tool_calls: toolCalls, sources };
  }
  return runLoop(input, pending.conversation_id, toolCalls, sources, tracker);
}
