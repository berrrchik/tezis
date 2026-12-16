import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TEXT = (
  "Мониторинг сервиса начинается с вопроса, какие метрики важны пользователю. " +
  "Нужны стоимость и токены каждого запроса к модели, время ответа, вызванные " +
  "инструменты, ошибки и повторы. Затем эти данные попадают в Prometheus и " +
  "журнал запросов, а агент отвечает по числам, не придумывая причины."
);

async function startApp(port: number, env: Record<string, string> = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "tezis-ops-"));
  const child = spawn(process.execPath, ["dist/server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      MOCK_AI: "1",
      DATA_DIR: dataDir,
      PROMETHEUS_URL: "",
      OPS_REPORT_INTERVAL_MS: "3600000",
      OPS_ALERT_POLL_MS: "3600000",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("server timeout")), 6000);
    child.stdout.on("data", (chunk) => {
      if (String(chunk).includes("tezis api")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on("exit", (code) => reject(new Error(`server exited ${code}`)));
  });
  return {
    port,
    dataDir,
    close: async () => {
      child.kill("SIGTERM");
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error("waitFor timeout");
}

test("ops API, auth, feed, scheduled reports and alert watcher", async () => {
  let alertPolls = 0;
  const prom = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url?.startsWith("/api/v1/alerts")) {
      alertPolls += 1;
      res.end(
        JSON.stringify({
          status: "success",
          data: {
            alerts: [
              {
                labels: { alertname: "TezisErrorSpike", severity: "warning" },
                annotations: { summary: "Доля ошибок выше нормы", description: "Проверь ключ модели." },
                state: "firing",
                value: "0.5",
              },
            ],
          },
        }),
      );
      return;
    }
    if (req.url?.startsWith("/api/v1/query")) {
      res.end(JSON.stringify({ status: "success", data: { resultType: "vector", result: [] } }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ status: "error" }));
  });
  await new Promise<void>((resolve) => prom.listen(19090, "127.0.0.1", resolve));

  const app = await startApp(18086, {
    OPS_TOKEN: "ops-test-token",
    PROMETHEUS_URL: "http://127.0.0.1:19090",
    OPS_REPORT_INTERVAL_MS: "120",
    OPS_ALERT_POLL_MS: "80",
  });
  const base = `http://127.0.0.1:18086`;
  const headers = { "Content-Type": "application/json", "x-ops-token": "ops-test-token" };
  try {
    const denied = await fetch(`${base}/api/ops/summary`);
    assert.equal(denied.status, 401);
    const allowed = await fetch(`${base}/api/ops/summary`, { headers });
    assert.equal(allowed.status, 200);
    assert.equal((await allowed.json()).requests, 0);

    const brief = await fetch(`${base}/api/brief`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: TEXT }),
    });
    assert.equal(brief.status, 200);

    const ask = await fetch(`${base}/api/ops/ask`, {
      method: "POST",
      headers,
      body: JSON.stringify({ question: "Что происходит с сервисом?" }),
    });
    assert.equal(ask.status, 200);
    const askBody = await ask.json();
    assert.equal(askBody.status, "answer");
    assert.equal(askBody.tool_calls[0].name, "get_summary");
    assert.match(askBody.answer, /запросов/);
    assert.ok(askBody.usage.calls >= 2);

    const askDenied = await fetch(`${base}/api/ops/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "Что происходит?" }),
    });
    assert.equal(askDenied.status, 401);

    const summary = await fetch(`${base}/api/ops/summary?minutes=60`, { headers }).then((r) => r.json());
    assert.ok(summary.requests >= 2);
    assert.equal(summary.errors, 0);
    assert.ok(summary.most_expensive.some((item: { route: string }) => item.route === "/api/brief"));
    assert.equal(summary.monitoring.prometheus_configured, true);
    assert.equal(summary.daily.budget_usd, 0.5);

    const requests = await fetch(`${base}/api/ops/requests?minutes=60&limit=10`, { headers }).then((r) => r.json());
    assert.ok(requests.items.some((item: { route: string }) => item.route === "/api/ops/ask"));

    await waitFor(async () => {
      const feed = await fetch(`${base}/api/ops/reports?limit=30`, { headers }).then((r) => r.json());
      const hasReport = feed.items.some((item: { type: string }) => item.type === "report");
      const hasAlert = feed.items.some((item: { type: string }) => item.type === "alert");
      return hasReport && hasAlert;
    });
    const feed = await fetch(`${base}/api/ops/reports?limit=30`, { headers }).then((r) => r.json());
    const alertItems = feed.items.filter((item: { type: string }) => item.type === "alert");
    assert.equal(alertItems.length, 1);
    assert.match(alertItems[0].text, /TezisErrorSpike/);
    assert.match(alertItems[0].text, /Проверь ключ модели/);
    assert.ok(alertPolls >= 2);
    const reportItems = feed.items.filter((item: { type: string }) => item.type === "report");
    assert.ok(reportItems.length >= 1);
    assert.match(reportItems[0].text, /бюджет дня/);

    const manual = await fetch(`${base}/api/ops/report/send`, { method: "POST", headers, body: "{}" });
    assert.equal(manual.status, 200);
    const manualBody = await manual.json();
    assert.equal(manualBody.report.type, "report");
    assert.equal(manualBody.report.title, "Сводка по запросу");

    const metricsText = await fetch(`${base}/metrics`).then((r) => r.text());
    assert.match(metricsText, /tezis_requests_total\{route="\/api\/brief",kind="brief",status="ok"\} 1/);
    assert.match(metricsText, /tezis_model_calls_total\{route="\/api\/ops\/ask",kind="ops",model="mock",status="ok"\}/);
    assert.match(metricsText, /tezis_tool_calls_total\{tool="get_summary",status="ok"\}/);
  } finally {
    await app.close();
    await new Promise<void>((resolve) => prom.close(() => resolve()));
  }
});

test("real-mode retries, tokens, cost and errors are tracked without external network", async () => {
  let mode: "retry" | "unauthorized" = "retry";
  let responseCalls = 0;
  const llm = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/v1/embeddings") {
        res.end(JSON.stringify({ data: [{ embedding: [0.1, 0.2] }], usage: { prompt_tokens: 10, total_tokens: 10 } }));
        return;
      }
      responseCalls += 1;
      if (mode === "unauthorized") {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: { message: "invalid_api_key" } }));
        return;
      }
      if (responseCalls === 1) {
        res.statusCode = 429;
        res.end(JSON.stringify({ error: { message: "rate limit" } }));
        return;
      }
      const brief = {
        title: "Тестовый конспект",
        summary: "Краткое резюме без выдуманных фактов.",
        bullets: ["Первый тезис", "Второй тезис", "Третий тезис"],
        actions: ["Шаг первый", "Шаг второй", "Шаг третий"],
      };
      res.end(
        JSON.stringify({
          output_text: JSON.stringify(brief),
          usage: {
            input_tokens: 1000,
            input_tokens_details: { cached_tokens: 200 },
            output_tokens: 100,
            total_tokens: 1100,
          },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => llm.listen(19091, "127.0.0.1", resolve));
  const app = await startApp(18087, {
    MOCK_AI: "0",
    OPENAI_API_KEY: "test-key",
    OPENAI_BASE_URL: "http://127.0.0.1:19091/v1",
    MODEL_RETRY_DELAY_MS: "1",
    DAILY_PAID_LIMIT: "40",
    OPS_TOKEN: "ops-test-token",
    OPS_DAILY_BUDGET_USD: "0.5",
  });
  const base = "http://127.0.0.1:18087";
  const headers = { "Content-Type": "application/json", "x-ops-token": "ops-test-token" };
  try {
    const first = await fetch(`${base}/api/brief`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: TEXT }),
    });
    assert.equal(first.status, 200);
    assert.equal((await first.json()).model, "gpt-6-luna");

    const summary1 = await fetch(`${base}/api/ops/summary`, { headers }).then((r) => r.json());
    assert.equal(summary1.requests, 1);
    assert.equal(summary1.errors, 0);
    assert.equal(summary1.retries, 1);
    assert.ok(Math.abs(summary1.cost_usd - 0.000132) < 1e-9, `cost=${summary1.cost_usd}`);
    assert.equal(summary1.tokens.input_tokens, 1010);
    assert.equal(summary1.tokens.cached_tokens, 200);
    assert.equal(summary1.embedding_calls, 1);
    assert.equal(summary1.tokens.output_tokens, 100);
    assert.equal(summary1.most_expensive[0].route, "/api/brief");

    mode = "unauthorized";
    const second = await fetch(`${base}/api/brief`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: `${TEXT} Другой текст для проверки ошибки.` }),
    });
    assert.equal(second.status, 502);
    assert.match((await second.json()).error, /401/);

    const summary2 = await fetch(`${base}/api/ops/summary`, { headers }).then((r) => r.json());
    assert.equal(summary2.requests, 2);
    assert.equal(summary2.errors, 1);
    assert.equal(summary2.error_rate, 0.5);
    assert.equal(summary2.error_rate_percent, 50);

    const errors = await fetch(`${base}/api/ops/requests?only_errors=1`, { headers }).then((r) => r.json());
    assert.equal(errors.items.length, 1);
    assert.equal(errors.items[0].route, "/api/brief");
    assert.equal(errors.items[0].status, "error");
    assert.equal(errors.items[0].http_status, 502);
    assert.match(errors.items[0].error, /401/);

    const metricsText = await fetch(`${base}/metrics`).then((r) => r.text());
    assert.match(metricsText, /tezis_model_retries_total\{route="\/api\/brief",kind="brief",model="gpt-6-luna"\} 1/);
    assert.match(metricsText, /tezis_model_calls_total\{route="\/api\/brief",kind="brief",model="gpt-6-luna",status="error"\} 1/);
    assert.match(metricsText, /tezis_model_cost_usd_total\{route="\/api\/brief",kind="brief",model="gpt-6-luna"\} 0\.000132/);
  } finally {
    await app.close();
    await new Promise<void>((resolve) => llm.close(() => resolve()));
  }
});

test("assistant tool calls and multi-call requests are tracked", async () => {
  const llm = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/v1/embeddings") {
        res.end(JSON.stringify({ data: [{ embedding: [0.1, 0.2] }], usage: { prompt_tokens: 5, total_tokens: 5 } }));
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const hasToolOutput = Array.isArray(body.input) && body.input.some((item: any) => item.type === "function_call_output");
      if (hasToolOutput) {
        res.end(
          JSON.stringify({
            output_text: "Поиск выполнен, ничего не найдено.",
            usage: { input_tokens: 50, output_tokens: 10, total_tokens: 60 },
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          output: [
            {
              type: "function_call",
              call_id: "call_search_1",
              name: "search_briefs",
              arguments: JSON.stringify({ query: "RAG" }),
            },
          ],
          usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => llm.listen(19094, "127.0.0.1", resolve));
  const app = await startApp(18088, {
    MOCK_AI: "0",
    OPENAI_API_KEY: "test-key",
    OPENAI_BASE_URL: "http://127.0.0.1:19094/v1",
    MODEL_RETRY_DELAY_MS: "1",
    DAILY_PAID_LIMIT: "40",
    OPS_TOKEN: "ops-test-token",
  });
  const base = "http://127.0.0.1:18088";
  const headers = { "Content-Type": "application/json", "x-ops-token": "ops-test-token" };
  try {
    const chat = await fetch(`${base}/api/assistant/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Найди конспект про RAG" }),
    });
    assert.equal(chat.status, 200);
    const chatBody = await chat.json();
    assert.equal(chatBody.status, "answer");
    assert.equal(chatBody.tool_calls[0].name, "search_briefs");

    const requests = await fetch(`${base}/api/ops/requests?minutes=5&include_embeddings=0`, { headers }).then((r) => r.json());
    const assistantRecord = requests.items.find((item: { route: string }) => item.route === "/api/assistant/chat");
    assert.ok(assistantRecord);
    assert.equal(assistantRecord.calls, 2);
    assert.equal(assistantRecord.tokens.input_tokens, 150);
    assert.equal(assistantRecord.tokens.output_tokens, 30);
    assert.equal(assistantRecord.tools[0].name, "search_briefs");
    assert.equal(assistantRecord.tools[0].status, "ok");
    assert.ok(assistantRecord.cost_usd > 0);

    const metricsText = await fetch(`${base}/metrics`).then((r) => r.text());
    assert.match(metricsText, /tezis_tool_calls_total\{tool="search_briefs",status="ok"\} 1/);
    assert.match(metricsText, /tezis_model_calls_total\{route="\/api\/assistant\/chat",kind="assistant",model="gpt-6-luna",status="ok"\} 2/);
  } finally {
    await app.close();
    await new Promise<void>((resolve) => llm.close(() => resolve()));
  }
});
