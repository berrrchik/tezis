#!/usr/bin/env node
// Воспроизводимый нагрузочный сценарий «Тезиса» без захардкоженного адреса.
// BASE_URL=https://your-domain.example node scripts/load-test.mjs sequence --out after.json
// BASE_URL=https://your-domain.example node scripts/load-test.mjs burst --count 6 --out burst.json
// Внимание: в реальном режиме sequence/burst делают платные вызовы модели,
// если ответов ещё нет в кэше сервиса. Запускайте только с разрешением.

import { writeFile } from "node:fs/promises";

const args = process.argv.slice(2);
const mode = args[0];
const options = {};
for (let index = 1; index < args.length; index += 1) {
  const key = args[index];
  if (key.startsWith("--")) {
    const name = key.slice(2);
    const value = args[index + 1] && !args[index + 1].startsWith("--") ? args[++index] : "1";
    options[name] = value;
  }
}
const base = (options.base || process.env.BASE_URL || "").replace(/\/+$/, "");
if (!base) {
  console.error("Укажите BASE_URL или --base; адрес не хранится в репозитории.");
  process.exit(2);
}
if (mode !== "sequence" && mode !== "burst") {
  console.error("Режим: sequence или burst.");
  process.exit(2);
}

const TEXT_A =
  "Конспект про устойчивость сервиса при пиковой нагрузке: сначала фиксируем исходные " +
  "стоимость и задержку на одинаковых запросах, потом включаем кэш повторных ответов, " +
  "сокращаем инструкции и описания инструментов, вводим суточный лимит пользователя и " +
  "общий бюджет. Очередь ограничивает число одновременных обращений к модели, таймаут и " +
  "один повтор спасают от зависаний, а понятные сообщения объясняют пользователю причину " +
  "отказа вместо пустого ответа.";
const QUESTION_ASSISTANT = "Сколько всего конспектов?";
const QUESTION_OPS = "Что происходит с сервисом?";

async function request(method, path, body) {
  const started = Date.now();
  try {
    const response = await fetch(base + path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(120_000),
    });
    const text = await response.text();
    let data;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text.slice(0, 500);
    }
    return {
      status: response.status,
      ms: Date.now() - started,
      retryAfter: response.headers.get("retry-after"),
      body: data,
    };
  } catch (error) {
    return {
      status: 0,
      ms: Date.now() - started,
      body: { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) },
    };
  }
}

async function snapshot() {
  const [summary, health, records] = await Promise.all([
    request("GET", "/api/ops/summary?minutes=60"),
    request("GET", "/api/health"),
    request("GET", "/api/ops/requests?minutes=10&limit=100"),
  ]);
  return { summary, health, records };
}

const startedAt = new Date().toISOString();
let result;
if (mode === "sequence") {
  const text = options.text || TEXT_A;
  const plan = [
    ["brief_new", "/api/brief", { text }],
    ["brief_repeat", "/api/brief", { text }],
    ["assistant_1", "/api/assistant/chat", { message: QUESTION_ASSISTANT }],
    ["assistant_2", "/api/assistant/chat", { message: QUESTION_ASSISTANT }],
    ["ops_1", "/api/ops/ask", { question: QUESTION_OPS }],
    ["ops_2", "/api/ops/ask", { question: QUESTION_OPS }],
  ];
  const requests = [];
  for (const [name, path, body] of plan) {
    const response = await request("POST", path, body);
    requests.push({ name, ...response });
  }
  result = { mode, started_at: startedAt, finished_at: new Date().toISOString(), text_length: text.length, requests };
} else {
  const count = Math.max(2, Math.min(20, Math.floor(Number(options.count || 6))));
  const nonce = options.nonce || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const barrier = { waiters: [] };
  const send = (name, text) =>
    new Promise((resolve) => {
      barrier.waiters.push(async () => {
        const response = await request("POST", "/api/brief", { text });
        resolve({ name, ...response });
      });
      if (barrier.waiters.length === count) {
        const ready = barrier.waiters.splice(0);
        for (const start of ready) void start();
      } else {
        setTimeout(() => {
          const ready = barrier.waiters.splice(0);
          for (const start of ready) void start();
        }, 100);
      }
    });
  const calls = [];
  for (let index = 1; index <= count; index += 1) {
    const text =
      `Параллельный запрос номер ${index} к сервису Тезис для проверки очереди и устойчивости под нагрузкой. ` +
      "Нужно убедиться, что при одновременных обращениях сервис не теряет ответы: часть запросов " +
      "выполняется сразу, часть ждёт в очереди, а лишние получают понятное сообщение с кодом ошибки. " +
      `Вариант текста ${index} сохраняет достаточную длину для проверки конспекта и метрик. ` +
      `Метка запуска ${nonce}.`;
    calls.push(send(`parallel_${index}`, text));
  }
  const results = (await Promise.all(calls)).sort((a, b) => a.name.localeCompare(b.name));
  result = { mode, started_at: startedAt, finished_at: new Date().toISOString(), count, nonce, results };
}
result.after = await snapshot();

const serialized = JSON.stringify(result, null, 2) + "\n";
if (options.out) await writeFile(options.out, serialized, "utf8");
if (result.mode === "burst") {
  for (const row of result.results) {
    console.log(row.name, row.status, `${row.ms} ms`, row.body?.code || "", row.body?.cached ?? "", String(row.body?.error || "").slice(0, 80));
  }
} else {
  for (const row of result.requests) {
    console.log(row.name, row.status, `${row.ms} ms`, row.body?.cached ?? "", row.body?.usage?.cost_usd ?? "");
  }
}
const summary = result.after.summary.body || {};
console.log("summary", {
  requests: summary.requests,
  errors: summary.errors,
  cost_usd: summary.cost_usd,
  cache_hits: summary.cache_hits,
  cache_misses: summary.cache_misses,
  tiers: summary.tiers,
});
if (options.out) console.log("saved", options.out);
