import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelQueue } from "./model-queue.js";

const TEXT = (
  "Надёжность сервиса под нагрузкой начинается с измерений: нужно понимать стоимость, " +
  "токены, задержку и ошибки каждого запроса. Затем добавляются кэш повторных ответов, " +
  "сокращение инструкций, лимиты пользователя и дневной бюджет сервиса."
);

function briefPayload(usage = { input_tokens: 1000, output_tokens: 100, total_tokens: 1100 }) {
  return {
    output_text: JSON.stringify({
      title: "Тестовый конспект",
      summary: "Краткое резюме.",
      bullets: ["Первый", "Второй", "Третий"],
      actions: ["Раз", "Два", "Три"],
    }),
    usage,
  };
}

async function startApp(port: number, env: Record<string, string> = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "tezis-reliability-"));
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
    const timer = setTimeout(() => reject(new Error("server timeout")), 7000);
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.stdout.on("data", (chunk) => {
      if (String(chunk).includes("tezis api")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on("exit", (code) => reject(new Error(`server exited ${code}: ${stderr.slice(-400)}`)));
  });
  return {
    base: `http://127.0.0.1:${port}`,
    close: async () => {
      child.kill("SIGTERM");
      await new Promise((resolve) => setTimeout(resolve, 30));
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

async function startFakeLlm(
  port: number,
  handler: (body: any, path: string, seq: number) => { status?: number; json: any; delayMs?: number },
) {
  let seq = 0;
  const seen: Array<{ path: string; body: any }> = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", async () => {
      let body: any = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      } catch {
        body = {};
      }
      const path = req.url || "";
      seen.push({ path, body });
      let reply: { status?: number; json: any; delayMs?: number };
      if (path === "/v1/embeddings") {
        reply = { json: { data: [{ embedding: [0.1, 0.2] }], usage: { prompt_tokens: 2, total_tokens: 2 } } };
      } else {
        seq += 1;
        reply = handler(body, path, seq);
      }
      if (reply.delayMs) await new Promise((resolve) => setTimeout(resolve, reply.delayMs));
      if (res.destroyed) return;
      res.writeHead(reply.status || 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(reply.json));
    });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    seen,
    responses: () => seen.filter((item) => item.path === "/v1/responses"),
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function post(base: string, path: string, body: unknown) {
  const r = await fetch(base + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data, headers: r.headers };
}

test("cache for assistant/ops works and invalidates on library change", async () => {
  const app = await startApp(18100, {
    MOCK_AI: "1",
    USER_DAILY_LIMIT: "10",
    ASSISTANT_CACHE_TTL_MS: "5000",
    OPS_CACHE_TTL_MS: "250",
  });
  try {
    const brief1 = await post(app.base, "/api/brief", { text: `${TEXT} Первый текст для библиотеки.` });
    assert.equal(brief1.status, 200);

    const a1 = await post(app.base, "/api/assistant/chat", { message: "Сколько всего конспектов?" });
    assert.equal(a1.status, 200);
    assert.equal(a1.data.cached, undefined);
    assert.match(a1.data.answer, /1/);
    const a2 = await post(app.base, "/api/assistant/chat", { message: "  Сколько   всего конспектов? " });
    assert.equal(a2.status, 200);
    assert.equal(a2.data.cached, true);
    assert.equal(a2.data.answer, a1.data.answer);

    const brief2 = await post(app.base, "/api/brief", { text: `${TEXT} Второй текст для библиотеки.` });
    assert.equal(brief2.status, 200);
    const a3 = await post(app.base, "/api/assistant/chat", { message: "Сколько всего конспектов?" });
    assert.equal(a3.status, 200);
    assert.equal(a3.data.cached, undefined);
    assert.match(a3.data.answer, /2/);

    const o1 = await post(app.base, "/api/ops/ask", { question: "Что происходит с сервисом?" });
    assert.equal(o1.status, 200);
    assert.equal(o1.data.cached, undefined);
    const o2 = await post(app.base, "/api/ops/ask", { question: "Что происходит с сервисом?" });
    assert.equal(o2.status, 200);
    assert.equal(o2.data.cached, true);
    assert.equal(o2.data.usage.calls, 0);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const o3 = await post(app.base, "/api/ops/ask", { question: "Что происходит с сервисом?" });
    assert.equal(o3.status, 200);
    assert.equal(o3.data.cached, undefined);

    const summary = await fetch(app.base + "/api/ops/summary?minutes=60").then((r) => r.json());
    assert.ok(summary.cache_hits >= 2, `cache_hits=${summary.cache_hits}`);
    assert.ok(summary.cache_misses >= 4, `cache_misses=${summary.cache_misses}`);
    assert.ok(summary.cache_hit_rate > 0);
    const metrics = await fetch(app.base + "/metrics").then((r) => r.text());
    assert.match(metrics, /tezis_cache_hits_total\{route="\/api\/assistant\/chat"\}/);
    assert.match(metrics, /tezis_cache_hits_total\{route="\/api\/ops\/ask"\}/);
  } finally {
    await app.close();
  }
});

test("user daily limit and hard service budget return clear 429 and stop model calls", async () => {
  const llm = await startFakeLlm(19101, () => ({ json: briefPayload() }));
  const app = await startApp(18101, {
    MOCK_AI: "0",
    OPENAI_API_KEY: "test-key",
    OPENAI_BASE_URL: "http://127.0.0.1:19101/v1",
    DAILY_PAID_LIMIT: "100",
    USER_DAILY_LIMIT: "2",
    CHEAP_MAX_CHARS: "0",
    OPS_DAILY_BUDGET_USD: "0.5",
    MODEL_RETRY_DELAY_MS: "1",
  });
  const appBudget = await startApp(18102, {
    MOCK_AI: "0",
    OPENAI_API_KEY: "test-key",
    OPENAI_BASE_URL: "http://127.0.0.1:19101/v1",
    DAILY_PAID_LIMIT: "100",
    USER_DAILY_LIMIT: "10",
    CHEAP_MAX_CHARS: "0",
    OPS_DAILY_BUDGET_USD: "0.000001",
    MODEL_RETRY_DELAY_MS: "1",
  });
  try {
    const first = await post(app.base, "/api/brief", { text: `${TEXT} Лимит-текст 1.` });
    assert.equal(first.status, 200);
    const second = await post(app.base, "/api/brief", { text: `${TEXT} Лимит-текст 2.` });
    assert.equal(second.status, 200);
    const third = await post(app.base, "/api/brief", { text: `${TEXT} Лимит-текст 3.` });
    assert.equal(third.status, 429);
    assert.equal(third.data.code, "user_limit");
    assert.match(third.data.error, /лимит/i);
    assert.ok(third.headers.get("retry-after"));
    const cachedAfterLimit = await post(app.base, "/api/brief", { text: `${TEXT} Лимит-текст 1.` });
    assert.equal(cachedAfterLimit.status, 200);
    assert.equal(cachedAfterLimit.data.cached, true);
    assert.equal(llm.responses().length, 2);

    const beforeBudgetCalls = llm.responses().length;
    const budget = await post(appBudget.base, "/api/brief", { text: `${TEXT} Бюджет-текст.` });
    assert.equal(budget.status, 429);
    assert.equal(budget.data.code, "service_budget");
    assert.match(budget.data.error, /бюджет/i);
    assert.ok(budget.headers.get("retry-after"));
    assert.equal(llm.responses().length, beforeBudgetCalls);
  } finally {
    await app.close();
    await appBudget.close();
    await llm.close();
  }
});

test("short brief uses flex tier and falls back to standard when flex fails", async () => {
  let mode: "ok" | "flex-error" = "ok";
  const llm = await startFakeLlm(19103, (body) => {
    if (mode === "flex-error" && body.service_tier === "flex") {
      return { status: 400, json: { error: { message: "flex is not available" } } };
    }
    return { json: briefPayload() };
  });
  const app = await startApp(18103, {
    MOCK_AI: "0",
    OPENAI_API_KEY: "test-key",
    OPENAI_BASE_URL: "http://127.0.0.1:19103/v1",
    DAILY_PAID_LIMIT: "40",
    USER_DAILY_LIMIT: "20",
    CHEAP_MAX_CHARS: "350",
    OPS_DAILY_BUDGET_USD: "0.5",
    MODEL_RETRY_DELAY_MS: "1",
  });
  try {
    const shortText = `${TEXT} Короткий.`; // ~270 chars
    const longText = `${TEXT} ${"Дополнительное предложение про надёжность и бюджет. ".repeat(3)}`;
    assert.ok(shortText.length < 350);
    assert.ok(longText.length > 350);
    assert.equal((await post(app.base, "/api/brief", { text: shortText })).status, 200);
    assert.equal((await post(app.base, "/api/brief", { text: longText })).status, 200);
    const calls = llm.responses();
    assert.equal(calls[0].body.service_tier, "flex");
    assert.equal(calls[1].body.service_tier, undefined);

    const records = await fetch(app.base + "/api/ops/requests?minutes=5&limit=10")
      .then((r) => r.json());
    const flexRecord = records.items.find((item: any) => item.id && item.tier === "flex");
    const standardRecord = records.items.find((item: any) => item.id && item.tier === "standard");
    assert.ok(flexRecord);
    assert.ok(standardRecord);
    assert.ok(Math.abs(flexRecord.cost_usd - 0.000075) < 1e-9, `flex cost=${flexRecord.cost_usd}`);
    assert.ok(Math.abs(standardRecord.cost_usd - 0.00015) < 1e-9, `standard cost=${standardRecord.cost_usd}`);

    // При ошибке flex приложение повторяет вызов в standard и отвечает 200.
    mode = "flex-error";
    const before = llm.responses().length;
    const fallbackText = `${TEXT} Фолбэк.`;
    const fallback = await post(app.base, "/api/brief", { text: fallbackText });
    assert.equal(fallback.status, 200);
    const fallbackCalls = llm.responses().slice(before);
    assert.equal(fallbackCalls.length, 2);
    assert.equal(fallbackCalls[0].body.service_tier, "flex");
    assert.equal(fallbackCalls[1].body.service_tier, undefined);
  } finally {
    await app.close();
    await llm.close();
  }
});

test("queue accepts 2 active + 2 waiting, rejects excess 503 and per-minute limit 429", async () => {
  const llm = await startFakeLlm(19104, () => ({ json: briefPayload(), delayMs: 180 }));
  const app = await startApp(18104, {
    MOCK_AI: "0",
    OPENAI_API_KEY: "test-key",
    OPENAI_BASE_URL: "http://127.0.0.1:19104/v1",
    DAILY_PAID_LIMIT: "50",
    USER_DAILY_LIMIT: "10",
    CHEAP_MAX_CHARS: "0",
    OPS_DAILY_BUDGET_USD: "0.5",
    MODEL_MAX_CONCURRENT: "2",
    MODEL_MAX_QUEUE: "2",
    MODEL_QUEUE_TIMEOUT_MS: "1000",
    MODEL_TIMEOUT_MS: "5000",
    MODEL_RETRY_DELAY_MS: "1",
  });
  try {
    const calls = Array.from({ length: 6 }, (_, index) =>
      post(app.base, "/api/brief", { text: `${TEXT} Параллельный запрос номер ${index + 1}.` }),
    );
    const results = await Promise.all(calls);
    const statuses = results.map((item) => item.status).sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 200, 200, 200, 429, 503]);
    const rejected = results.find((item) => item.status === 503)!;
    assert.equal(rejected.data.code, "queue_full");
    assert.match(rejected.data.error, /очеред/i);
    assert.ok(rejected.headers.get("retry-after"));
    const limited = results.find((item) => item.status === 429)!;
    assert.equal(limited.data.code, "rate_limit");
    assert.equal(limited.data.limit, 5);
    assert.match(limited.data.error, /много запросов/i);
    assert.ok(limited.data.retry_after >= 1);
    assert.ok(limited.data.reset_at);
    assert.ok(limited.headers.get("retry-after"));
    assert.equal(llm.responses().length, 4);
    for (const ok of results.filter((item) => item.status === 200)) {
      assert.ok(ok.data.title);
      assert.ok(ok.data.summary);
    }
    const metrics = await fetch(app.base + "/metrics").then((r) => r.text());
    assert.match(metrics, /tezis_queue_rejected_total\{reason="queue_full"\} 1/);
    assert.match(metrics, /tezis_model_queue_wait_seconds_count 2/);
    assert.match(metrics, /tezis_model_queue_depth 0/);
  } finally {
    await app.close();
    await llm.close();
  }
});

test("queue timeout is rejected and model timeout retries once then returns 504", async () => {
  const queue = new ModelQueue(1, 1, 30);
  const release1 = await queue.acquire();
  const waiting = queue.acquire();
  await assert.rejects(() => queue.acquire(), /очеред/i);
  await assert.rejects(waiting, /время ожидания|очеред/i);
  release1();
  assert.equal(queue.active, 0);

  const llm = await startFakeLlm(19105, () => ({ json: briefPayload(), delayMs: 250 }));
  const app = await startApp(18105, {
    MOCK_AI: "0",
    OPENAI_API_KEY: "test-key",
    OPENAI_BASE_URL: "http://127.0.0.1:19105/v1",
    DAILY_PAID_LIMIT: "20",
    USER_DAILY_LIMIT: "10",
    CHEAP_MAX_CHARS: "0",
    OPS_DAILY_BUDGET_USD: "0.5",
    MODEL_TIMEOUT_MS: "80",
    MODEL_MAX_RETRIES: "1",
    MODEL_RETRY_DELAY_MS: "5",
  });
  try {
    const response = await post(app.base, "/api/brief", { text: `${TEXT} Таймаут-текст.` });
    assert.equal(response.status, 504);
    assert.equal(response.data.code, "model_timeout");
    assert.match(response.data.error, /не ответила|таймаут/i);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(llm.responses().length, 2);
  } finally {
    await app.close();
    await llm.close();
  }
});

test("401 from model is not retried and user sees clear 502 error", async () => {
  const llm = await startFakeLlm(19106, () => ({
    status: 401,
    json: { error: { message: "invalid_api_key" } },
  }));
  const app = await startApp(18106, {
    MOCK_AI: "0",
    OPENAI_API_KEY: "test-key",
    OPENAI_BASE_URL: "http://127.0.0.1:19106/v1",
    DAILY_PAID_LIMIT: "20",
    USER_DAILY_LIMIT: "10",
    CHEAP_MAX_CHARS: "0",
    OPS_DAILY_BUDGET_USD: "0.5",
    MODEL_RETRY_DELAY_MS: "1",
  });
  try {
    const response = await post(app.base, "/api/brief", { text: `${TEXT} Ошибка ключа.` });
    assert.equal(response.status, 502);
    assert.match(response.data.error, /401/);
    assert.match(response.data.error, /invalid_api_key/);
    assert.equal(llm.responses().length, 1);
  } finally {
    await app.close();
    await llm.close();
  }
});

test("assistant counts one daily request even with several model steps and blocks before model when limit is exhausted", async () => {
  const llm = await startFakeLlm(19107, (_body, _path, seq) => {
    if (seq === 1) {
      return {
        json: {
          output: [
            {
              type: "function_call",
              call_id: "call_count_1",
              name: "count_briefs",
              arguments: "{}",
            },
          ],
          usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
        },
      };
    }
    return {
      json: {
        output_text: "Всего конспектов: 0.",
        usage: { input_tokens: 120, output_tokens: 10, total_tokens: 130 },
      },
    };
  });
  const app = await startApp(18107, {
    MOCK_AI: "0",
    OPENAI_API_KEY: "test-key",
    OPENAI_BASE_URL: "http://127.0.0.1:19107/v1",
    DAILY_PAID_LIMIT: "1",
    USER_DAILY_LIMIT: "10",
    CHEAP_MAX_CHARS: "0",
    OPS_DAILY_BUDGET_USD: "0.5",
    MODEL_RETRY_DELAY_MS: "1",
  });
  try {
    const first = await post(app.base, "/api/assistant/chat", { message: "Сколько всего конспектов?" });
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.equal(first.data.status, "answer");
    assert.match(first.data.answer, /0/);
    assert.equal(first.data.tool_calls[0].name, "count_briefs");
    assert.equal(llm.responses().length, 2);

    const health = await fetch(app.base + "/api/health").then((r) => r.json());
    assert.equal(health.daily_limit, 1);
    assert.equal(health.used_today, 1);
    assert.equal(health.remaining_today, 0);

    const cached = await post(app.base, "/api/assistant/chat", { message: "Сколько всего конспектов?" });
    assert.equal(cached.status, 200);
    assert.equal(cached.data.cached, true);
    assert.equal(llm.responses().length, 2);

    const blocked = await post(app.base, "/api/assistant/chat", { message: "Что умеет MCP?" });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.data.code, "global_limit");
    assert.match(blocked.data.error, /лимит/i);
    assert.doesNotMatch(blocked.data.error, /демо/i);
    assert.equal(blocked.data.limit, 1);
    assert.ok(blocked.headers.get("retry-after"));
    assert.ok(blocked.data.reset_at);
    assert.equal(llm.responses().length, 2);
  } finally {
    await app.close();
    await llm.close();
  }
});
