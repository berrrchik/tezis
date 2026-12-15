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
    if (!response.ok) throw new Error(data.answer || `HTTP ${response.status}`);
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
    if (!response.ok) throw new Error(data.answer || `HTTP ${response.status}`);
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
