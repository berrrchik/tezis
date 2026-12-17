import { LIMITS, type BriefResponse } from "@tezis/contracts";
import examples from "./examples.json";

const $ = <T extends HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

const text = $<HTMLTextAreaElement>("text");
const counter = $<HTMLSpanElement>("counter");
const run = $<HTMLButtonElement>("run");
const status = $<HTMLSpanElement>("status");
const error = $<HTMLParagraphElement>("error");
const result = $<HTMLElement>("result");
const title = $<HTMLHeadingElement>("title");
const summary = $<HTMLParagraphElement>("summary");
const bullets = $<HTMLUListElement>("bullets");
const actions = $<HTMLOListElement>("actions");
const model = $<HTMLSpanElement>("model");
const cached = $<HTMLSpanElement>("cached");
const health = $<HTMLSpanElement>("health");

const SAMPLES: Record<string, string> = {
  local:
    "Локальная модель работает на устройстве пользователя и не отправляет данные внешнему провайдеру. Память считается как число параметров, умноженное на размер числа: FP16 — два байта, INT8 — один байт, INT4 — примерно половина байта. Квантование уменьшает память, но может терять точность. Контекст тоже занимает память: чем длиннее промпт, тем больше нужно места под KV-кэш и тем медленнее обработка. Для проверки гипотез нужен одинаковый набор вопросов, одинаковая температура и несколько повторов. Нельзя сравнивать модели по одному удачному ответу. Сравнивать модели нужно на одинаковых вопросах.",
  pipeline:
    "Пилот агентного пайплайна начинается с baseline: как задача выполняется сейчас, сколько времени занимает и где нужен человек. Затем выбирается golden set из десяти похожих задач с известными дефектами. На пилоте сравниваются precision, recall, время до первого результата и стоимость принятой задачи. Если качество не хуже, а стоимость ниже, пайплайн масштабируют; если нет — дорабатывают или останавливают. Главное — не делать метрику целью: она лишь косвенный показатель.",
  rag:
    "Поиск по документам начинается с нарезки на чанки: слишком крупные теряют точность, слишком мелкие рвут смысл. Затем вопрос и чанки превращаются в векторы, а к результатам добавляется лексический поиск по точным именам. Гибридная выдача объединяет оба списка и отдаёт top-4. Модель отвечает только по найденному контексту, указывает источники и цитаты, а на слабом контексте говорит «не знаю». Проверка цитат и отказ важнее красивого ответа.",
};

function updateCounter(): void {
  const length = text.value.trim().length;
  counter.textContent = `${length} / ${LIMITS.maxChars}`;
  const short = length > 0 && length < LIMITS.minChars;
  counter.classList.toggle("counter-short", short);
  text.setAttribute("aria-invalid", short ? "true" : "false");
}

function showError(message: string): void {
  error.hidden = false;
  error.textContent = message;
}

function clearError(): void {
  error.hidden = true;
  error.textContent = "";
}

function render(data: BriefResponse): void {
  title.textContent = data.title;
  summary.textContent = data.summary;
  bullets.replaceChildren(
    ...data.bullets.map((line) => {
      const item = document.createElement("li");
      item.textContent = line;
      return item;
    }),
  );
  actions.replaceChildren(
    ...data.actions.map((line) => {
      const item = document.createElement("li");
      item.textContent = line;
      return item;
    }),
  );
  model.textContent = data.model;
  cached.textContent = data.cached ? "из кэша" : "новый запрос";
  result.hidden = false;
  result.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function submit(): Promise<void> {
  const value = text.value.trim();
  clearError();
  result.hidden = true;
  if (value.length < LIMITS.minChars) {
    showError(`Нужно минимум ${LIMITS.minChars} символов.`);
    return;
  }
  run.disabled = true;
  status.classList.add("loading");
  status.textContent = "Модель читает текст…";
  const started = Date.now();
  try {
    const response = await fetch("/api/brief", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: value }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    render(data as BriefResponse);
    status.classList.remove("loading");
    status.textContent = `Готово за ${((Date.now() - started) / 1000).toFixed(1)} с`;
  } catch (problem) {
    status.classList.remove("loading");
    status.textContent = "";
    showError(problem instanceof Error ? problem.message : "Не удалось получить конспект.");
  } finally {
    run.disabled = false;
  }
}

function renderExamples(): void {
  const box = document.getElementById("examples-list");
  if (!box) return;
  box.replaceChildren(
    ...examples.map((item, index) => {
      const { response } = item;
      const block = document.createElement("div");
      block.className = "answer";

      const head = document.createElement("div");
      head.className = "example-head";
      const label = document.createElement("b");
      label.textContent = `Пример ${index + 1} · ${item.label}`;
      const meta = document.createElement("span");
      meta.className = "meta";
      meta.textContent = `${item.input.length} символов · ${response.model} · реальный прогон`;
      head.append(label, meta);

      const input = document.createElement("p");
      input.className = "example-input";
      input.textContent = `«${item.input.slice(0, 150)}…»`;

      const title = document.createElement("p");
      title.className = "example-title";
      title.textContent = response.title;

      const summary = document.createElement("p");
      summary.textContent = `Резюме: ${response.summary}`;

      const bullets = document.createElement("p");
      bullets.textContent = `Тезисы: ${response.bullets.map((line, i) => `${i + 1}) ${line}`).join(" ")}`;

      const actions = document.createElement("p");
      actions.textContent = `Действия: ${response.actions.map((line, i) => `${i + 1}) ${line}`).join(" ")}`;

      const fill = document.createElement("button");
      fill.type = "button";
      fill.className = "btn-sm";
      fill.textContent = "Открыть в форме";
      fill.addEventListener("click", () => {
        text.value = item.input;
        updateCounter();
        text.scrollIntoView({ behavior: "smooth", block: "center" });
        text.focus();
      });

      block.append(head, input, title, summary, bullets, actions, fill);
      return block;
    }),
  );
}

function checkHealth(): void {
  fetch("/api/health")
    .then((response) => response.json())
    .then((data) => {
      health.textContent = data.mock
        ? "Сервер: mock-режим"
        : `Сервер: ${data.model}`;
    })
    .catch(() => {
      health.textContent = "Сервер недоступен";
    });
}

run.addEventListener("click", submit);
document.querySelectorAll<HTMLButtonElement>("[data-sample]").forEach((button) => {
  button.addEventListener("click", () => {
    text.value = SAMPLES[button.dataset.sample || ""] || "";
    updateCounter();
    text.focus();
  });
});
text.addEventListener("input", updateCounter);
text.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") void submit();
});

updateCounter();
renderExamples();
checkHealth();

// --- AI-помощник: инструменты, RAG, подтверждение изменений ---
type ToolCallLog = { name: string; args?: unknown; ok?: boolean; error?: string; preview?: string };
type AssistantReply = {
  status: string;
  answer?: string;
  error?: string;
  cached?: boolean;
  conversation_id?: string;
  tool_calls?: ToolCallLog[];
  sources?: Array<{ id: string; title: string }>;
  pending?: { id: string; tool: string; preview: string; expires_in_sec: number };
};

let conversationId: string | undefined;

const assistantLog = $<HTMLElement>("assistant-log");
const assistantEmpty = $<HTMLElement>("assistant-empty");
const assistantInput = $<HTMLInputElement>("assistant-input");
const assistantSend = $<HTMLButtonElement>("assistant-send");
const assistantStatus = $<HTMLSpanElement>("assistant-status");
const assistantPending = $<HTMLElement>("assistant-pending");

function addAssistantMessage(role: "user" | "bot", reply: AssistantReply): HTMLElement {
  assistantEmpty?.remove();
  const message = document.createElement("div");
  message.className = `message ${role === "user" ? "message--user" : "message--bot"}`;
  const head = document.createElement("div");
  head.className = "message-head";
  const who = document.createElement("span");
  who.textContent = role === "user" ? "Вы" : "Помощник";
  const badge = document.createElement("span");
  badge.textContent = reply.status === "confirmation_required" ? "нужно подтверждение"
    : reply.status === "error" || reply.status === "expired" ? "ошибка"
    : reply.status === "cancelled" ? "отменено" : "ответ";
  head.append(who, badge);

  const body = document.createElement("div");
  body.className = "message-body";
  body.textContent = reply.answer || "";

  message.append(head, body);

  const calls = reply.tool_calls || [];
  if (calls.length) {
    const list = document.createElement("ul");
    list.className = "memory-list";
    for (const call of calls) {
      const item = document.createElement("li");
      const mark = call.ok === true ? "✓" : call.ok === false ? "✗" : "⏳";
      item.textContent = `${mark} ${call.name} ${call.args ? JSON.stringify(call.args) : ""}${call.error ? ` — ${call.error}` : ""}`;
      list.append(item);
    }
    message.append(list);
  }

  const sources = reply.sources || [];
  if (sources.length) {
    const box = document.createElement("div");
    box.className = "message-sources";
    box.textContent = `Источники: ${sources.map((s) => `${s.id} «${s.title}»`).join("; ")}`;
    message.append(box);
  }

  assistantLog.append(message);
  message.scrollIntoView({ behavior: "smooth", block: "nearest" });
  return message;
}

function showPending(pending: NonNullable<AssistantReply["pending"]>): void {
  assistantPending.hidden = false;
  assistantPending.replaceChildren();
  const card = document.createElement("div");
  card.className = "answer";
  const title = document.createElement("b");
  title.textContent = `Подтвердите изменение: ${pending.preview}`;
  const meta = document.createElement("span");
  meta.className = "meta";
  meta.textContent = `${pending.tool} · действует ${pending.expires_in_sec} с`;
  const actionsRow = document.createElement("div");
  actionsRow.className = "actions";
  const approve = document.createElement("button");
  approve.type = "button";
  approve.className = "btn-primary";
  approve.textContent = "Подтвердить";
  const decline = document.createElement("button");
  decline.type = "button";
  decline.className = "btn-sm";
  decline.textContent = "Отмена";
  approve.addEventListener("click", () => void confirmPending(pending.id, true));
  decline.addEventListener("click", () => void confirmPending(pending.id, false));
  actionsRow.append(approve, decline);
  card.append(title, meta, actionsRow);
  assistantPending.append(card);
}

async function confirmPending(pendingId: string, approve: boolean): Promise<void> {
  assistantPending.hidden = true;
  assistantPending.replaceChildren();
  assistantStatus.classList.add("loading");
  assistantStatus.textContent = approve ? "Выполняю подтверждённое действие…" : "Отменяю…";
  try {
    const response = await fetch("/api/assistant/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pending_id: pendingId, approve }),
    });
    const data = (await response.json()) as AssistantReply;
    if (!response.ok) throw new Error(data.error || data.answer || `HTTP ${response.status}`);
    addAssistantMessage("bot", data);
    if (data.status === "confirmation_required" && data.pending) showPending(data.pending);
  } catch (problem) {
    addAssistantMessage("bot", { status: "error", answer: problem instanceof Error ? problem.message : "Ошибка подтверждения." });
  } finally {
    assistantStatus.classList.remove("loading");
    assistantStatus.textContent = "";
  }
}

async function sendAssistant(messageText?: string): Promise<void> {
  const value = (messageText ?? assistantInput.value).trim();
  if (!value) return;
  if (!messageText) assistantInput.value = "";
  assistantPending.hidden = true;
  assistantPending.replaceChildren();
  addAssistantMessage("user", { status: "answer", answer: value });
  assistantSend.disabled = true;
  assistantStatus.classList.add("loading");
  assistantStatus.textContent = "Помощник выбирает инструмент…";
  const started = Date.now();
  try {
    const response = await fetch("/api/assistant/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: value, conversation_id: conversationId }),
    });
    const data = (await response.json()) as AssistantReply;
    if (!response.ok) throw new Error(data.error || data.answer || `HTTP ${response.status}`);
    if (data.conversation_id) conversationId = data.conversation_id;
    addAssistantMessage("bot", data);
    if (data.status === "confirmation_required" && data.pending) showPending(data.pending);
    assistantStatus.classList.remove("loading");
    assistantStatus.textContent = `${((Date.now() - started) / 1000).toFixed(1)} с`;
  } catch (problem) {
    addAssistantMessage("bot", { status: "error", answer: problem instanceof Error ? problem.message : "Помощник недоступен." });
    assistantStatus.classList.remove("loading");
    assistantStatus.textContent = "";
  } finally {
    assistantSend.disabled = false;
  }
}

assistantSend.addEventListener("click", () => void sendAssistant());
assistantInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") void sendAssistant();
});
document.querySelectorAll<HTMLButtonElement>("[data-assistant-sample]").forEach((button) => {
  button.addEventListener("click", () => {
    assistantInput.value = button.dataset.assistantSample || "";
    assistantInput.focus();
  });
});

// --- Наблюдатель: метрики, вопросы агенту и лента сводок ---
type OpsSummary = {
  period_minutes: number;
  requests: number;
  errors: number;
  error_rate_percent: number;
  retries: number;
  cost_usd: number;
  tokens: { input_tokens: number; cached_tokens: number; output_tokens: number; total_tokens: number };
  tool_calls: Record<string, number>;
  embedding_calls: number;
  daily: { date: string; cost_usd: number; budget_usd: number; over_budget: boolean };
  monitoring: {
    source: string;
    prometheus_configured: boolean;
    up: boolean | null;
    p95_latency_seconds: number;
  };
};
type OpsFeedItem = {
  id: string;
  at: string;
  type: "report" | "alert";
  title: string;
  text: string;
  delivered: { telegram: boolean; webhook: boolean };
  delivery_error?: string;
};
type OpsToolCall = { name: string; args?: unknown; ok?: boolean; error?: string };
type OpsAskResponse = {
  status: "answer" | "error";
  answer: string;
  tool_calls: OpsToolCall[];
  usage?: { calls: number; tokens?: unknown; cost_usd: number; retries: number };
  error?: string;
};

const opsBadge = $<HTMLSpanElement>("ops-badge");
const opsError = $<HTMLParagraphElement>("ops-error");
const opsCost = $<HTMLDivElement>("ops-cost");
const opsCostNote = $<HTMLDivElement>("ops-cost-note");
const opsRequests = $<HTMLDivElement>("ops-requests");
const opsRequestsNote = $<HTMLDivElement>("ops-requests-note");
const opsP95 = $<HTMLDivElement>("ops-p95");
const opsP95Note = $<HTMLDivElement>("ops-p95-note");
const opsTools = $<HTMLDivElement>("ops-tools");
const opsToolsNote = $<HTMLDivElement>("ops-tools-note");
const opsQuestion = $<HTMLInputElement>("ops-question");
const opsAsk = $<HTMLButtonElement>("ops-ask");
const opsAskStatus = $<HTMLSpanElement>("ops-ask-status");
const opsChat = $<HTMLElement>("ops-chat");
const opsFeed = $<HTMLElement>("ops-feed");
let opsLoaded = false;
let opsLoading = false;

function opsTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const text = new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(date);
  return `${text.replace(",", "")} UTC`;
}

function renderOpsSummary(summary: OpsSummary): void {
  const up = summary.monitoring.up;
  if (up === true) {
    opsBadge.className = "badge badge--ok";
    opsBadge.textContent = "мониторинг ok";
  } else if (up === false) {
    opsBadge.className = "badge badge--error";
    opsBadge.textContent = "мониторинг down";
  } else {
    opsBadge.className = "badge";
    opsBadge.textContent = summary.monitoring.prometheus_configured ? "Prometheus: нет данных" : "журнал запросов";
  }
  opsCost.textContent = `$${Number(summary.cost_usd || 0).toFixed(6)}`;
  opsCostNote.textContent = `за сутки $${Number(summary.daily.cost_usd || 0).toFixed(6)} из $${Number(summary.daily.budget_usd || 0).toFixed(2)}`;
  opsRequests.textContent = String(summary.requests);
  opsRequestsNote.textContent = `ошибки ${summary.errors} · ${summary.error_rate_percent} % · повторы ${summary.retries}`;
  opsP95.textContent = `${Number(summary.monitoring.p95_latency_seconds || 0).toFixed(1)} с`;
  opsP95Note.textContent = `${summary.monitoring.source === "journal+prometheus" ? "Prometheus" : "журнал"} · сервис ${up === false ? "down" : up === true ? "up" : "н/д"}`;
  const entries = Object.entries(summary.tool_calls || {});
  const total = entries.reduce((sum, [, count]) => sum + Number(count || 0), 0);
  opsTools.textContent = String(total);
  opsToolsNote.textContent = entries.length
    ? entries.slice(0, 4).map(([name, count]) => `${name} ${count}`).join(" · ")
    : "пока нет вызовов";
}

function renderOpsFeed(items: OpsFeedItem[]): void {
  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "Сводок ещё нет: первая придёт по расписанию или при алерте.";
    opsFeed.replaceChildren(empty);
    return;
  }
  opsFeed.replaceChildren(
    ...items.map((item) => {
      const article = document.createElement("article");
      article.className = `ops-feed-item${item.type === "alert" ? " ops-feed-item--alert" : ""}`;
      const head = document.createElement("div");
      head.className = "ops-feed-head-row";
      const title = document.createElement("span");
      title.className = "ops-feed-title";
      title.textContent = item.title;
      const meta = document.createElement("span");
      meta.className = "ops-feed-meta";
      const delivered = item.delivered?.telegram ? "Telegram доставлено" : "веб-лента";
      meta.textContent = `${opsTime(item.at)} · ${delivered}${item.delivery_error ? " · ошибка доставки" : ""}`;
      head.append(title, meta);
      const body = document.createElement("pre");
      body.className = "ops-feed-text";
      body.textContent = item.text;
      article.append(head, body);
      return article;
    }),
  );
}

function addOpsMessage(
  role: "user" | "bot",
  messageText: string,
  metaText?: string,
  toolCalls?: OpsToolCall[],
): HTMLElement {
  const message = document.createElement("div");
  message.className = `message ${role === "user" ? "message--user" : "message--bot"}`;
  const head = document.createElement("div");
  head.className = "message-head";
  const who = document.createElement("span");
  who.textContent = role === "user" ? "Вы" : "Наблюдатель";
  const meta = document.createElement("span");
  meta.textContent = metaText || (role === "user" ? "вопрос" : "ответ");
  head.append(who, meta);
  const body = document.createElement("div");
  body.className = "message-body";
  body.textContent = messageText;
  message.append(head, body);
  if (toolCalls && toolCalls.length) {
    const list = document.createElement("ul");
    list.className = "ops-tool-log";
    for (const tool of toolCalls) {
      const item = document.createElement("li");
      const args = tool.args ? ` ${JSON.stringify(tool.args).slice(0, 100)}` : "";
      item.textContent = `${tool.ok === false ? "✗" : "✓"} ${tool.name}${args}${tool.error ? ` — ${tool.error}` : ""}`;
      list.append(item);
    }
    message.append(list);
  }
  opsChat.append(message);
  message.scrollIntoView({ behavior: "smooth", block: "nearest" });
  return message;
}

async function loadOps(silent = false): Promise<void> {
  if (opsLoading) return;
  opsLoading = true;
  if (!silent) {
    opsError.hidden = true;
    opsError.textContent = "";
    opsBadge.className = "badge";
    opsBadge.textContent = "загрузка…";
  }
  try {
    const [summaryResponse, feedResponse] = await Promise.all([
      fetch("/api/ops/summary?minutes=60"),
      fetch("/api/ops/reports?limit=20"),
    ]);
    const summaryData = (await summaryResponse.json().catch(() => ({}))) as Partial<OpsSummary> & { error?: string };
    if (!summaryResponse.ok) throw new Error(summaryData.error || `HTTP ${summaryResponse.status}`);
    const feedData = (await feedResponse.json().catch(() => ({}))) as { items?: OpsFeedItem[]; error?: string };
    if (!feedResponse.ok) throw new Error(feedData.error || `HTTP ${feedResponse.status}`);
    renderOpsSummary(summaryData as OpsSummary);
    renderOpsFeed(Array.isArray(feedData.items) ? feedData.items : []);
    opsLoaded = true;
    opsError.hidden = true;
    opsError.textContent = "";
  } catch (problem) {
    const message = problem instanceof Error ? problem.message : "Наблюдатель недоступен.";
    opsError.hidden = false;
    opsError.textContent = `Не удалось загрузить метрики наблюдателя: ${message}`;
    opsBadge.className = "badge badge--error";
    opsBadge.textContent = "ошибка";
    if (!opsLoaded) {
      opsCost.textContent = "—";
      opsRequests.textContent = "—";
      opsP95.textContent = "—";
      opsTools.textContent = "—";
      opsCostNote.textContent = "нет данных";
      opsRequestsNote.textContent = "нет данных";
      opsP95Note.textContent = "нет данных";
      opsToolsNote.textContent = "нет данных";
    }
  } finally {
    opsLoading = false;
  }
}

async function askOps(questionText?: string): Promise<void> {
  const value = (questionText ?? opsQuestion.value).trim();
  if (!value || opsAsk.disabled) return;
  if (!questionText) opsQuestion.value = "";
  opsAsk.disabled = true;
  opsAskStatus.classList.add("loading");
  opsAskStatus.textContent = "Наблюдатель запрашивает метрики…";
  addOpsMessage("user", value);
  const pending = addOpsMessage("bot", "Запрашиваю метрики…", "загрузка");
  const started = Date.now();
  try {
    const response = await fetch("/api/ops/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: value }),
    });
    const data = (await response.json().catch(() => ({}))) as OpsAskResponse;
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    pending.remove();
    const elapsed = ((Date.now() - started) / 1000).toFixed(1);
    const calls = data.usage?.calls ?? (data.tool_calls?.length ?? 0) + 1;
    const cost = Number(data.usage?.cost_usd ?? 0).toFixed(6);
    addOpsMessage(
      "bot",
      data.answer || "Наблюдатель вернул пустой ответ.",
      `${data.status === "error" ? "ошибка" : "ответ"} · ${elapsed} с · ${calls} вызовов · $${cost}`,
      data.tool_calls || [],
    );
    opsAskStatus.classList.remove("loading");
    opsAskStatus.textContent = `${elapsed} с`;
    void loadOps(true);
  } catch (problem) {
    pending.remove();
    const message = problem instanceof Error ? problem.message : "Наблюдатель недоступен.";
    addOpsMessage("bot", `Не удалось получить ответ: ${message}.`, "ошибка");
    opsAskStatus.classList.remove("loading");
    opsAskStatus.textContent = "";
  } finally {
    opsAsk.disabled = false;
  }
}

opsAsk.addEventListener("click", () => void askOps());
opsQuestion.addEventListener("keydown", (event) => {
  if (event.key === "Enter") void askOps();
});
document.querySelectorAll<HTMLButtonElement>("[data-ops-sample]").forEach((button) => {
  button.addEventListener("click", () => {
    opsQuestion.value = button.dataset.opsSample || "";
    opsQuestion.focus();
  });
});
void loadOps(false);
window.setInterval(() => {
  if (!document.hidden) void loadOps(true);
}, 15000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void loadOps(true);
});
