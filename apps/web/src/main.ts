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
    void loadMap(true);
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

// --- Карта знаний: темы, связи, поиск и маршрут между конспектами ---
type LibraryMapNode = {
  id: string;
  title: string;
  summary: string;
  created_at: string;
  updated_at: string;
  cluster: number;
  x: number;
  y: number;
  degree: number;
  keywords: string[];
};
type LibraryMapEdge = {
  from: string;
  to: string;
  similarity: number;
  shared: string[];
  same_cluster: boolean;
};
type LibraryMapCluster = { id: number; label: string; size: number; keywords: string[] };
type LibraryMapInsight = {
  kind: "bridge" | "pair" | "isolated" | "cluster";
  text: string;
  node_ids: string[];
};
type LibraryMapResponse = {
  ok: boolean;
  method: string;
  stats: {
    briefs: number;
    edges: number;
    clusters: number;
    isolated: number;
    embeddings_ready?: boolean;
    embeddings_vectors?: number;
    embeddings_total?: number;
  };
  nodes: LibraryMapNode[];
  edges: LibraryMapEdge[];
  clusters: LibraryMapCluster[];
  insights: LibraryMapInsight[];
  error?: string;
};
type MapPathEdge = { from: string; to: string; similarity: number; shared: string[] };
type LibraryPathResponse = {
  ok?: boolean;
  found?: boolean;
  from?: string;
  to?: string;
  nodes?: string[];
  edges?: MapPathEdge[];
  steps?: number;
  message?: string;
  error?: string;
  code?: string;
};
type MapPathData = { nodes: string[]; edges: MapPathEdge[]; steps: number };

const mapLoading = $<HTMLDivElement>("map-loading");
const mapContent = $<HTMLDivElement>("map-content");
const mapErrorBox = $<HTMLDivElement>("map-error-box");
const mapError = $<HTMLParagraphElement>("map-error");
const mapEmpty = $<HTMLParagraphElement>("map-empty");
const mapRetry = $<HTMLButtonElement>("map-retry");
const mapRefresh = $<HTMLButtonElement>("map-refresh");
const mapBadge = $<HTMLSpanElement>("map-badge");
const mapInsights = $<HTMLDivElement>("map-insights");
const mapClusters = $<HTMLDivElement>("map-clusters");
const mapSearch = $<HTMLInputElement>("map-search");
const mapSearchStatus = $<HTMLParagraphElement>("map-search-status");
const mapPathBox = $<HTMLDivElement>("map-path");
const mapPathBtn = $<HTMLButtonElement>("map-path-btn");
const mapStage = $<HTMLDivElement>("map-stage");
const mapEdges = document.getElementById("map-edges") as unknown as SVGSVGElement;
const mapNodesBox = $<HTMLDivElement>("map-nodes");
const mapPanel = $<HTMLElement>("map-panel");
const mapMethod = $<HTMLSpanElement>("map-method");
const mapUpdated = $<HTMLSpanElement>("map-updated");

type MapPhase = "loading" | "ready" | "empty" | "error";
const mapState: {
  phase: MapPhase;
  map: LibraryMapResponse | null;
  errorMessage: string;
  selectedId: string | null;
  cluster: number | null;
  query: string;
  highlight: Set<string>;
  mode: "normal" | "path";
  pathFrom: string | null;
  pathTo: string | null;
  path: MapPathData | null;
  pathLoading: boolean;
  pathNotFound: string | null;
  pathError: string | null;
  requestSeq: number;
  pathSeq: number;
} = {
  phase: "loading",
  map: null,
  errorMessage: "",
  selectedId: null,
  cluster: null,
  query: "",
  highlight: new Set<string>(),
  mode: "normal",
  pathFrom: null,
  pathTo: null,
  path: null,
  pathLoading: false,
  pathNotFound: null,
  pathError: null,
  requestSeq: 0,
  pathSeq: 0,
};

function pluralMap(count: number, one: string, few: string, many: string): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  return mod10 === 1 && mod100 !== 11 ? one : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? few : many;
}

function normalizeMapText(value: string): string {
  return value.toLowerCase().replace(/ё/g, "е");
}

function mapNodeMatches(node: LibraryMapNode, query: string): boolean {
  const tokens = normalizeMapText(query).trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const haystack = normalizeMapText([node.title, node.summary, ...node.keywords].join(" "));
  return tokens.every((token) => haystack.includes(token));
}

function mapEdgeKey(a: string, b: string): string {
  return [a, b].sort().join("|");
}

function mapClusterColor(clusterId: number): number {
  return (Math.max(0, clusterId) % 4) + 1;
}

function resetMapPath(): void {
  mapState.mode = "normal";
  mapState.pathFrom = null;
  mapState.pathTo = null;
  mapState.path = null;
  mapState.pathLoading = false;
  mapState.pathNotFound = null;
  mapState.pathError = null;
  mapState.pathSeq += 1;
}

function mapNodeById(id: string): LibraryMapNode | undefined {
  return mapState.map?.nodes.find((node) => node.id === id);
}

function clearMapSearch(): void {
  mapState.query = "";
  mapSearch.value = "";
}

async function requestMapPath(from: string, to: string): Promise<void> {
  const seq = ++mapState.pathSeq;
  mapState.pathLoading = true;
  mapState.path = null;
  mapState.pathNotFound = null;
  mapState.pathError = null;
  renderMap();
  try {
    const response = await fetch(`/api/library/map/path?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    const data = (await response.json().catch(() => ({}))) as LibraryPathResponse;
    if (seq !== mapState.pathSeq) return;
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    if (data.found && Array.isArray(data.nodes) && Array.isArray(data.edges)) {
      mapState.path = { nodes: data.nodes, edges: data.edges, steps: Number(data.steps ?? data.edges.length) };
      mapState.pathLoading = false;
    } else {
      mapState.pathLoading = false;
      mapState.path = null;
      mapState.pathNotFound = data.message || "Общих тем между конспектами не нашлось — попробуйте другую пару.";
    }
  } catch (problem) {
    if (seq !== mapState.pathSeq) return;
    mapState.pathLoading = false;
    mapState.path = null;
    mapState.pathNotFound = null;
    mapState.pathError = problem instanceof Error ? problem.message : "Не удалось построить путь.";
  }
  renderMap();
}

function handleMapNodeClick(id: string): void {
  if (mapState.phase !== "ready" || !mapState.map) return;
  if (mapState.mode === "path") {
    if (mapState.pathLoading) return;
    if (!mapState.pathTo) {
      if (id === mapState.pathFrom) return;
      mapState.pathTo = id;
      mapState.selectedId = id;
      void requestMapPath(mapState.pathFrom as string, id);
      return;
    }
    mapState.pathFrom = id;
    mapState.pathTo = null;
    mapState.path = null;
    mapState.pathNotFound = null;
    mapState.pathError = null;
    mapState.pathSeq += 1;
    mapState.pathLoading = false;
    mapState.selectedId = id;
    renderMap();
    return;
  }
  mapState.selectedId = id;
  mapState.highlight.clear();
  renderMap();
}

function startMapPathFrom(id: string): void {
  mapState.mode = "path";
  mapState.pathFrom = id;
  mapState.pathTo = null;
  mapState.path = null;
  mapState.pathLoading = false;
  mapState.pathNotFound = null;
  mapState.pathError = null;
  mapState.pathSeq += 1;
  mapState.selectedId = id;
  mapState.highlight.clear();
  clearMapSearch();
  renderMap();
}

function renderMapStates(): void {
  const phase = mapState.phase;
  mapLoading.hidden = phase !== "loading";
  mapErrorBox.hidden = phase !== "error";
  mapEmpty.hidden = phase !== "empty";
  mapContent.hidden = phase !== "ready";
  if (phase === "loading") {
    mapBadge.className = "badge";
    mapBadge.textContent = "загрузка…";
  } else if (phase === "error") {
    mapBadge.className = "badge badge--error";
    mapBadge.textContent = "ошибка";
    mapError.textContent = `Не удалось загрузить карту знаний: ${mapState.errorMessage || "сервис недоступен."}`;
  } else if (phase === "empty") {
    mapBadge.className = "badge";
    mapBadge.textContent = "0 конспектов";
  } else if (mapState.map) {
    const stats = mapState.map.stats;
    mapBadge.className = "badge badge--ok";
    mapBadge.textContent = `${stats.briefs} ${pluralMap(stats.briefs, "конспект", "конспекта", "конспектов")} · ${stats.clusters} ${pluralMap(stats.clusters, "тема", "темы", "тем")} · ${stats.edges} ${pluralMap(stats.edges, "связь", "связи", "связей")}`;
  }
}

function renderMapInsights(): void {
  if (!mapState.map) return;
  mapInsights.replaceChildren();
  if (!mapState.map.insights.length) {
    mapInsights.hidden = true;
    return;
  }
  mapInsights.hidden = false;
  for (const item of mapState.map.insights) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `map-insight map-insight--${item.kind}`;
    button.textContent = item.text;
    button.addEventListener("click", () => {
      const first = item.node_ids.find((id) => mapNodeById(id));
      if (first) mapState.selectedId = first;
      mapState.cluster = null;
      mapState.highlight = new Set(item.node_ids);
      clearMapSearch();
      resetMapPath();
      renderMap();
    });
    mapInsights.append(button);
  }
}

function renderMapClusters(): void {
  if (!mapState.map) return;
  mapClusters.replaceChildren();
  const all = document.createElement("button");
  all.type = "button";
  all.className = "map-cluster" + (mapState.cluster === null ? " is-active" : "");
  all.textContent = "Все темы";
  all.addEventListener("click", () => {
    mapState.cluster = null;
    mapState.highlight.clear();
    resetMapPath();
    renderMap();
  });
  mapClusters.append(all);
  for (const cluster of mapState.map.clusters) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "map-cluster" + (mapState.cluster === cluster.id ? " is-active" : "");
    button.dataset.cluster = String(cluster.id);
    const dot = document.createElement("span");
    dot.className = "map-dot";
    dot.dataset.color = String(mapClusterColor(cluster.id));
    button.append(dot, document.createTextNode(`${cluster.label} · ${cluster.size}`));
    button.addEventListener("click", () => {
      mapState.cluster = mapState.cluster === cluster.id ? null : cluster.id;
      mapState.highlight.clear();
      const first = mapState.map?.nodes.find((node) => mapState.cluster === null || node.cluster === mapState.cluster);
      if (first) mapState.selectedId = first.id;
      resetMapPath();
      renderMap();
    });
    mapClusters.append(button);
  }
}

function renderMapSearchStatus(): void {
  const query = mapState.query.trim();
  if (!query || !mapState.map) {
    mapSearchStatus.hidden = true;
    mapSearchStatus.textContent = "";
    return;
  }
  const found = mapState.map.nodes.filter((node) => mapNodeMatches(node, query)).length;
  mapSearchStatus.hidden = false;
  mapSearchStatus.textContent = found
    ? `Поиск «${query}»: найдено ${found} ${pluralMap(found, "конспект", "конспекта", "конспектов")}`
    : `Поиск «${query}»: ничего не найдено`;
}

function renderMapPathBox(): void {
  mapPathBox.replaceChildren();
  mapPathBox.hidden = mapState.mode !== "path";
  mapPathBtn.classList.toggle("is-active", mapState.mode === "path");
  mapPathBtn.textContent = mapState.mode === "path" ? "Отменить путь" : "Связать два конспекта";
  if (mapState.mode !== "path") return;

  const label = document.createElement("span");
  label.className = "hint map-path-label";
  if (mapState.pathLoading) {
    label.textContent = "Ищу общий путь между конспектами…";
  } else if (mapState.pathError) {
    label.textContent = `Не удалось построить путь: ${mapState.pathError}`;
  } else if (mapState.path) {
    const steps = mapState.path.steps;
    label.textContent = `Путь между конспектами · ${steps} ${pluralMap(steps, "шаг", "шага", "шагов")}`;
  } else if (mapState.pathNotFound) {
    label.textContent = `Путь: ${mapState.pathNotFound}`;
  } else if (!mapState.pathFrom) {
    label.textContent = "Путь: выберите первый конспект";
  } else if (!mapState.pathTo) {
    const fromNode = mapNodeById(mapState.pathFrom);
    label.textContent = `Путь: от «${fromNode?.title || mapState.pathFrom}» выберите второй конспект`;
  } else {
    label.textContent = "Путь: выберите второй конспект";
  }
  mapPathBox.append(label);

  if (mapState.path) {
    const chain = document.createElement("div");
    chain.className = "map-path-chain";
    mapState.path.nodes.forEach((id, index) => {
      if (index > 0) {
        const arrow = document.createElement("span");
        arrow.className = "map-path-arrow";
        arrow.textContent = "→";
        chain.append(arrow);
      }
      const node = mapNodeById(id);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "map-path-step";
      button.textContent = node?.title || id;
      button.addEventListener("click", () => {
        mapState.selectedId = id;
        resetMapPath();
        renderMap();
      });
      chain.append(button);
    });
    mapPathBox.append(chain);

    const sharedParts = mapState.path.edges.map((edge) => {
      if (edge.shared.length) return edge.shared.slice(0, 2).join(", ");
      return `${Math.round(edge.similarity * 100)}% близости`;
    });
    if (sharedParts.length) {
      const shared = document.createElement("span");
      shared.className = "hint map-path-shared";
      shared.textContent = `общие темы на шагах: ${sharedParts.join(" · ")}`;
      mapPathBox.append(shared);
    }
  }

  if (mapState.pathError && mapState.pathFrom && mapState.pathTo) {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "btn-sm";
    retry.textContent = "Повторить";
    retry.addEventListener("click", () => void requestMapPath(mapState.pathFrom as string, mapState.pathTo as string));
    mapPathBox.append(retry);
  }

  const reset = document.createElement("button");
  reset.type = "button";
  reset.className = "btn-sm map-path-reset";
  reset.textContent = "Сбросить путь";
  reset.addEventListener("click", () => {
    resetMapPath();
    renderMap();
  });
  mapPathBox.append(reset);
}

function renderMapEdges(): void {
  if (!mapState.map) return;
  const nodes = new Map(mapState.map.nodes.map((node) => [node.id, node]));
  const edgeMap = new Map<string, LibraryMapEdge>();
  for (const edge of mapState.map.edges) edgeMap.set(mapEdgeKey(edge.from, edge.to), edge);
  if (mapState.mode === "path" && mapState.path) {
    for (const edge of mapState.path.edges) {
      const key = mapEdgeKey(edge.from, edge.to);
      if (edgeMap.has(key)) continue;
      const a = nodes.get(edge.from);
      const b = nodes.get(edge.to);
      if (!a || !b) continue;
      edgeMap.set(key, {
        from: edge.from,
        to: edge.to,
        similarity: edge.similarity,
        shared: edge.shared,
        same_cluster: a.cluster === b.cluster,
      });
    }
  }
  const query = mapState.query.trim();
  const matchIds = query ? new Set(mapState.map.nodes.filter((node) => mapNodeMatches(node, query)).map((node) => node.id)) : null;
  const pathKeys = mapState.mode === "path" && mapState.path
    ? new Set(mapState.path.edges.map((edge) => mapEdgeKey(edge.from, edge.to)))
    : null;
  const selectedId = mapState.selectedId;
  const highlight = mapState.highlight;
  mapEdges.replaceChildren();
  for (const [key, edge] of edgeMap) {
    const a = nodes.get(edge.from);
    const b = nodes.get(edge.to);
    if (!a || !b) continue;
    const isPath = Boolean(pathKeys && pathKeys.has(key));
    const pathMode = Boolean(pathKeys && pathKeys.size > 0);
    const neighborSelected = Boolean(selectedId && (edge.from === selectedId || edge.to === selectedId));
    const highlightedEdge = highlight.size > 0 && (highlight.has(edge.from) || highlight.has(edge.to));
    const strong =
      isPath ||
      neighborSelected ||
      (highlight.size > 1 && highlight.has(edge.from) && highlight.has(edge.to)) ||
      Boolean(matchIds && (matchIds.has(edge.from) || matchIds.has(edge.to)));
    const dimCluster = mapState.cluster !== null && a.cluster !== mapState.cluster && b.cluster !== mapState.cluster;
    const dimQuery = Boolean(matchIds && !matchIds.has(edge.from) && !matchIds.has(edge.to));
    const dim =
      (pathMode && !isPath) ||
      dimCluster ||
      dimQuery ||
      (!pathMode && !matchIds && highlight.size === 0 && mapState.cluster === null && !neighborSelected);
    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("x1", String(a.x * 100));
    line.setAttribute("y1", String(a.y * 100));
    line.setAttribute("x2", String(b.x * 100));
    line.setAttribute("y2", String(b.y * 100));
    line.setAttribute("vector-effect", "non-scaling-stroke");
    line.setAttribute("stroke-width", (isPath ? 2.6 : 1 + Math.min(1.6, edge.similarity * 2)).toFixed(2));
    line.setAttribute("class", `map-edge${edge.same_cluster ? "" : " is-cross"}${strong ? " is-strong" : ""}${isPath ? " is-path" : ""}${dim ? " is-dim" : ""}`);
    mapEdges.append(line);
  }
}

type MapBox = { x: number; y: number; w: number; h: number };

function estimateMapLabelBox(title: string): { w: number; h: number } {
  const maxWidth = 112;
  const charWidth = 5.9;
  const words = title.split(/\s+/).filter(Boolean);
  let lines = 1;
  let current = 0;
  let maxLine = 0;
  for (const word of words) {
    const wordWidth = word.length * charWidth;
    if (wordWidth > maxWidth) {
      if (current > 0) {
        lines += 1;
        maxLine = Math.max(maxLine, current);
        current = 0;
      }
      const extra = Math.ceil(wordWidth / maxWidth) - 1;
      lines += extra;
      maxLine = maxWidth;
      current = wordWidth - extra * maxWidth;
      continue;
    }
    if (current > 0 && current + charWidth + wordWidth > maxWidth) {
      lines += 1;
      maxLine = Math.max(maxLine, current);
      current = wordWidth;
    } else {
      current += (current > 0 ? charWidth : 0) + wordWidth;
    }
  }
  maxLine = Math.max(maxLine, current);
  const natural = words.reduce((sum, word, index) => sum + word.length * charWidth + (index > 0 ? charWidth : 0), 0);
  const width = natural > maxWidth ? maxWidth : Math.min(maxWidth, Math.max(24, natural + 4));
  return { w: width, h: Math.min(2, lines) * 13.4 + 2 };
}

function mapBoxOverlap(a: MapBox, b: MapBox): number {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

function placeMapLabels(nodes: LibraryMapNode[]): Map<string, MapBox> {
  const width = mapStage.clientWidth || 644;
  const height = mapStage.clientHeight || 520;
  const placed: MapBox[] = [];
  const result = new Map<string, MapBox>();
  const obstacles = nodes.map((node) => ({
    id: node.id,
    box: { x: node.x * width - 14, y: node.y * height - 14, w: 28, h: 28 } as MapBox,
  }));
  const order = [...nodes].sort((a, b) =>
    Number(b.id === mapState.selectedId) - Number(a.id === mapState.selectedId) ||
    b.degree - a.degree ||
    a.id.localeCompare(b.id),
  );
  for (const node of order) {
    const { w, h } = estimateMapLabelBox(node.title);
    const cx = node.x * width;
    const cy = node.y * height;
    const raw: Array<{ x: number; y: number; distance: number }> = [];
    const verticalShifts = [0, -18, 18, -36, 36];
    for (const shift of verticalShifts) {
      raw.push({ x: cx + 25, y: cy - h / 2 + shift, distance: Math.abs(shift) + 8 });
      raw.push({ x: cx - 25 - w, y: cy - h / 2 + shift, distance: Math.abs(shift) + 8 });
      raw.push({ x: cx - w / 2, y: cy + 14 + shift, distance: Math.abs(shift) + 14 });
      raw.push({ x: cx - w / 2, y: cy - h - 14 - shift, distance: Math.abs(shift) + 14 });
      raw.push({ x: cx + 19, y: cy - h - 6 + shift, distance: Math.abs(shift) + 12 });
      raw.push({ x: cx + 19, y: cy + 7 + shift, distance: Math.abs(shift) + 12 });
      raw.push({ x: cx - 19 - w, y: cy - h - 6 + shift, distance: Math.abs(shift) + 12 });
      raw.push({ x: cx - 19 - w, y: cy + 7 + shift, distance: Math.abs(shift) + 12 });
    }
    const horizontalShifts = [-34, 34, -68, 68];
    for (const shift of horizontalShifts) {
      raw.push({ x: cx - w / 2 + shift, y: cy + 14, distance: Math.abs(shift) + 16 });
      raw.push({ x: cx - w / 2 + shift, y: cy - h - 14, distance: Math.abs(shift) + 16 });
    }
    let bestScore = Infinity;
    let bestBox: MapBox = { x: 0, y: 0, w, h };
    raw.forEach((point) => {
      const x = Math.min(Math.max(point.x, 4), Math.max(4, width - w - 4));
      const y = Math.min(Math.max(point.y, 4), Math.max(4, height - h - 4));
      const box: MapBox = { x, y, w, h };
      let score = Math.abs(x - point.x) + Math.abs(y - point.y);
      score += point.distance * 0.25;
      for (const other of placed) score += mapBoxOverlap(box, other) * 12;
      for (const obstacle of obstacles) {
        if (obstacle.id === node.id) continue;
        score += mapBoxOverlap(box, obstacle.box) * 2;
      }
      if (score < bestScore) {
        bestScore = score;
        bestBox = box;
      }
    });
    placed.push(bestBox);
    result.set(node.id, bestBox);
  }
  return result;
}

function renderMapNodes(): void {
  if (!mapState.map) return;
  const query = mapState.query.trim();
  const matchIds = query ? new Set(mapState.map.nodes.filter((node) => mapNodeMatches(node, query)).map((node) => node.id)) : null;
  const pathSet = mapState.mode === "path" && mapState.path ? new Set(mapState.path.nodes) : null;
  const pathMode = Boolean(pathSet && pathSet.size > 0);
  const labelBoxes = placeMapLabels(mapState.map.nodes);
  const stageWidth = mapStage.clientWidth || 644;
  const stageHeight = mapStage.clientHeight || 520;
  mapNodesBox.replaceChildren();
  for (const node of mapState.map.nodes) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "map-node";
    button.dataset.id = node.id;
    button.dataset.color = String(mapClusterColor(node.cluster));
    button.style.left = `${(node.x * 100).toFixed(2)}%`;
    button.style.top = `${(node.y * 100).toFixed(2)}%`;
    if (node.id === mapState.selectedId) button.classList.add("is-selected");
    if ((matchIds && matchIds.has(node.id)) || (mapState.highlight.size > 0 && mapState.highlight.has(node.id))) {
      button.classList.add("is-match");
    }
    if (
      (mapState.cluster !== null && node.cluster !== mapState.cluster) ||
      (matchIds && !matchIds.has(node.id)) ||
      (pathMode && pathSet && !pathSet.has(node.id))
    ) {
      button.classList.add("is-muted");
    }
    if (mapState.mode === "path" && mapState.pathFrom === node.id) button.classList.add("is-path-start");
    if (pathMode && pathSet && pathSet.has(node.id)) button.classList.add("is-path");
    const cluster = mapState.map.clusters.find((item) => item.id === node.cluster);
    button.setAttribute("aria-label", `${node.title} — тема ${cluster?.label || `тема ${node.cluster + 1}`}`);
    button.setAttribute("aria-pressed", node.id === mapState.selectedId ? "true" : "false");
    const dot = document.createElement("span");
    dot.className = "map-node-dot";
    const label = document.createElement("span");
    label.className = "map-node-label";
    label.textContent = node.title;
    const labelBox = labelBoxes.get(node.id);
    if (labelBox) {
      label.style.left = `${(labelBox.x - node.x * stageWidth + 11).toFixed(1)}px`;
      label.style.top = `${(labelBox.y - node.y * stageHeight + 11).toFixed(1)}px`;
    }
    button.append(dot, label);
    button.addEventListener("click", () => handleMapNodeClick(node.id));
    mapNodesBox.append(button);
  }
}

function renderMapPanel(): void {
  if (!mapState.map) return;
  const nodes = new Map(mapState.map.nodes.map((node) => [node.id, node]));
  const node = nodes.get(mapState.selectedId || "") || mapState.map.nodes[0];
  if (!node) return;
  const cluster = mapState.map.clusters.find((item) => item.id === node.cluster) || {
    id: node.cluster,
    label: `тема ${node.cluster + 1}`,
    size: 1,
    keywords: [],
  };
  mapPanel.replaceChildren();

  const head = document.createElement("div");
  head.className = "map-panel-head";
  const dot = document.createElement("span");
  dot.className = "map-dot";
  dot.dataset.color = String(mapClusterColor(node.cluster));
  const chip = document.createElement("span");
  chip.className = "map-cluster-chip";
  chip.append(dot, document.createTextNode(`Тема: ${cluster.label}`));
  head.append(chip);

  const title = document.createElement("h3");
  title.textContent = node.title;
  const summary = document.createElement("p");
  summary.className = "map-summary";
  summary.textContent = node.summary || "Резюме не сохранено.";
  const kwTitle = document.createElement("p");
  kwTitle.className = "hint map-panel-label";
  kwTitle.textContent = "Ключевые слова";
  const kws = document.createElement("div");
  kws.className = "map-keywords";
  for (const keyword of node.keywords) {
    const chipKeyword = document.createElement("span");
    chipKeyword.className = "map-keyword";
    chipKeyword.textContent = keyword;
    kws.append(chipKeyword);
  }
  if (!node.keywords.length) {
    const none = document.createElement("span");
    none.className = "hint";
    none.textContent = "пока нет";
    kws.append(none);
  }

  const relatedTitle = document.createElement("p");
  relatedTitle.className = "hint map-panel-label";
  relatedTitle.textContent = "Связанные конспекты";
  const related = document.createElement("div");
  related.className = "map-related";
  const allLinks = mapState.map.edges
    .filter((edge) => edge.from === node.id || edge.to === node.id)
    .map((edge) => ({ edge, other: nodes.get(edge.from === node.id ? edge.to : edge.from) }))
    .filter((item): item is { edge: LibraryMapEdge; other: LibraryMapNode } => Boolean(item.other))
    .sort((a, b) => b.edge.similarity - a.edge.similarity || a.other.title.localeCompare(b.other.title));
  const links = allLinks.slice(0, 3);
  if (!links.length) {
    const none = document.createElement("p");
    none.className = "hint";
    none.textContent = "Связанных конспектов пока нет.";
    related.append(none);
  }
  for (const { edge, other } of links) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "map-related-item";
    const text = document.createElement("span");
    text.className = "map-related-title";
    const name = document.createElement("span");
    name.textContent = other.title;
    text.append(name);
    if (edge.shared.length) {
      const shared = document.createElement("span");
      shared.className = "map-related-shared";
      shared.textContent = `общие темы: ${edge.shared.slice(0, 3).join(", ")}`;
      text.append(shared);
    }
    const score = document.createElement("span");
    score.className = "map-related-score";
    score.textContent = `${Math.round(edge.similarity * 100)}%`;
    item.append(text, score);
    item.addEventListener("click", () => {
      if (mapState.mode === "path") {
        handleMapNodeClick(other.id);
        return;
      }
      mapState.selectedId = other.id;
      mapState.highlight.clear();
      renderMap();
    });
    related.append(item);
  }
  if (allLinks.length > links.length) {
    const more = document.createElement("p");
    more.className = "hint map-related-more";
    more.textContent = `и ещё ${allLinks.length - links.length} ${pluralMap(allLinks.length - links.length, "связанный конспект", "связанных конспекта", "связанных конспектов")}`;
    related.append(more);
  }

  const actions = document.createElement("div");
  actions.className = "map-panel-actions";
  const route = document.createElement("button");
  route.type = "button";
  route.className = "btn-sm";
  route.textContent = "Путь отсюда";
  route.disabled = mapState.map.nodes.length < 2;
  if (route.disabled) route.title = "Для пути нужны минимум два конспекта";
  route.addEventListener("click", () => {
    startMapPathFrom(node.id);
    mapStage.scrollIntoView({ behavior: "smooth", block: "center" });
  });
  const ask = document.createElement("button");
  ask.type = "button";
  ask.className = "btn-primary";
  ask.textContent = "Спросить помощника";
  ask.addEventListener("click", () => {
    assistantInput.value = `Покажи конспект ${node.id}`;
    const section = document.getElementById("assistant-section");
    section?.scrollIntoView({ behavior: "smooth", block: "start" });
    assistantInput.focus();
  });
  actions.append(route, ask);
  mapPanel.append(head, title, summary, kwTitle, kws, relatedTitle, related, actions);
}

function renderMap(): void {
  renderMapStates();
  if (mapState.phase !== "ready" || !mapState.map) return;
  renderMapInsights();
  renderMapClusters();
  renderMapSearchStatus();
  renderMapPathBox();
  renderMapEdges();
  renderMapNodes();
  renderMapPanel();
  const stats = mapState.map.stats;
  if (mapState.map.method.includes("hybrid")) {
    mapMethod.textContent = "Связи: TF-IDF + эмбеддинги RAG (гибрид) · раскладка детерминированная";
  } else if ((stats.embeddings_total || 0) > 0 && (stats.embeddings_vectors || 0) < (stats.embeddings_total || 0)) {
    mapMethod.textContent = `Связи: TF-IDF · эмбеддинги RAG ${stats.embeddings_vectors || 0}/${stats.embeddings_total || 0} — карта на общих словах`;
  } else {
    mapMethod.textContent = "Связи: общие темы текста (TF-IDF + косинус) · раскладка детерминированная";
  }
  const parts = [
    `${stats.briefs} ${pluralMap(stats.briefs, "конспект", "конспекта", "конспектов")}`,
    `${stats.clusters} ${pluralMap(stats.clusters, "тема", "темы", "тем")}`,
    `${stats.edges} ${pluralMap(stats.edges, "связь", "связи", "связей")}`,
  ];
  if (stats.isolated > 0) parts.push(`${stats.isolated} без связей`);
  mapUpdated.textContent = parts.join(" · ");
}

async function loadMap(keepSelection = false): Promise<void> {
  const seq = ++mapState.requestSeq;
  mapRefresh.disabled = true;
  if (!mapState.map || mapState.phase !== "ready") mapState.phase = "loading";
  renderMap();
  try {
    const response = await fetch("/api/library/map");
    const data = (await response.json().catch(() => ({}))) as LibraryMapResponse;
    if (seq !== mapState.requestSeq) return;
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    if (!Array.isArray(data.nodes) || !Array.isArray(data.edges) || !Array.isArray(data.clusters) || !Array.isArray(data.insights)) {
      throw new Error("Сервер вернул неполную карту.");
    }
    mapState.map = data;
    mapState.errorMessage = "";
    if (data.nodes.length === 0) {
      mapState.phase = "empty";
      mapState.selectedId = null;
      mapState.cluster = null;
    } else {
      mapState.phase = "ready";
      const keep = keepSelection && Boolean(mapState.selectedId) && data.nodes.some((node) => node.id === mapState.selectedId);
      if (!keep) mapState.selectedId = data.nodes[0].id;
      if (mapState.cluster !== null && !data.clusters.some((cluster) => cluster.id === mapState.cluster)) {
        mapState.cluster = null;
      }
    }
    if (mapState.mode === "path") resetMapPath();
    mapState.highlight.clear();
  } catch (problem) {
    if (seq !== mapState.requestSeq) return;
    mapState.phase = "error";
    const raw = problem instanceof Error ? problem.message : "";
    mapState.errorMessage = !raw || /failed to fetch|networkerror|load failed/i.test(raw)
      ? "сервис недоступен или нет соединения."
      : raw;
  } finally {
    if (seq === mapState.requestSeq) mapRefresh.disabled = false;
  }
  if (seq === mapState.requestSeq) renderMap();
}

mapRefresh.addEventListener("click", () => {
  if (!mapRefresh.disabled) void loadMap(true);
});
mapRetry.addEventListener("click", () => void loadMap(false));
mapSearch.addEventListener("input", () => {
  mapState.query = mapSearch.value;
  mapState.highlight.clear();
  renderMap();
});
mapSearch.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    clearMapSearch();
    renderMap();
    return;
  }
  if (event.key === "Enter" && mapState.map) {
    const first = mapState.map.nodes.find((node) => mapNodeMatches(node, mapState.query));
    if (first) {
      mapState.selectedId = first.id;
      mapState.cluster = null;
      mapState.highlight.clear();
      resetMapPath();
      renderMap();
    }
  }
});
mapPathBtn.addEventListener("click", () => {
  if (!mapState.map || mapState.phase !== "ready") return;
  if (mapState.mode === "path") {
    resetMapPath();
    renderMap();
    return;
  }
  if (!mapState.map.nodes.length) return;
  const from = mapState.selectedId || mapState.map.nodes[0].id;
  startMapPathFrom(from);
});
window.addEventListener("resize", () => {
  if (mapState.phase === "ready") renderMapNodes();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || mapState.mode !== "path") return;
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
  resetMapPath();
  renderMap();
});

void loadMap(false);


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
