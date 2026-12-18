import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TEXT_RAG = (
  "RAG-поиск по конспектам начинается с эмбеддингов и цитат: вопрос превращается " +
  "в вектор, находится контекст, а ответ опирается на источники. Гибридный поиск " +
  "добавляет точные слова и проверку цитат, чтобы контекст не терял смысл."
);
const TEXT_MODEL = (
  "Локальная модель работает в контексте пользователя и отвечает на вопрос без " +
  "внешнего провайдера. Контекст ограничен, поэтому вопрос и ответ надо проверять " +
  "на одинаковых примерах; модель и контекст экономят память устройства."
);
const TEXT_QUEUE = (
  "Очередь и лимиты защищают модель: вопрос пользователя ставится в очередь, " +
  "контекст запроса учитывается в бюджете, а ответ на повторный вопрос берётся " +
  "из кэша. Лимиты и очередь не тратят контекст модели без нужды."
);

async function startServer(port: number, library?: unknown) {
  const dataDir = await mkdtemp(join(tmpdir(), "tezis-map-api-"));
  if (library !== undefined) {
    await writeFile(join(dataDir, "library.json"), JSON.stringify(library), "utf8");
  }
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
      TELEGRAM_BOT_TOKEN: "",
      TELEGRAM_CHAT_ID: "",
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
    child.on("exit", (code) => reject(new Error(`server exited ${code}: ${stderr.slice(-300)}`)));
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

test("library map API handles empty library, modes and validation", async () => {
  const app = await startServer(18210);
  try {
    const empty = await fetch(app.base + "/api/library/map");
    assert.equal(empty.status, 200);
    const emptyBody = await empty.json();
    assert.equal(emptyBody.ok, true);
    assert.equal(emptyBody.stats.briefs, 0);
    assert.equal(emptyBody.stats.embeddings_ready, false);
    assert.equal(emptyBody.stats.embeddings_total, 0);
    assert.deepEqual(emptyBody.nodes, []);
    assert.deepEqual(emptyBody.edges, []);
    assert.deepEqual(emptyBody.insights, []);

    const missing = await fetch(app.base + "/api/library/map/path");
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).code, "missing_params");

    const unknown = await fetch(app.base + "/api/library/map/path?from=br_nope&to=br_nope2");
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).code, "brief_not_found");

    const postMap = await fetch(app.base + "/api/library/map", { method: "POST" });
    assert.equal(postMap.status, 405);
    assert.equal((await postMap.json()).code, "method_not_allowed");

    const postPath = await fetch(app.base + "/api/library/map/path?from=a&to=b", { method: "DELETE" });
    assert.equal(postPath.status, 405);
  } finally {
    await app.close();
  }
});

test("library map API builds map, path and does not touch model requests", async () => {
  const app = await startServer(18211);
  try {
    for (const text of [TEXT_RAG, TEXT_MODEL, TEXT_QUEUE]) {
      const response = await fetch(app.base + "/api/brief", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      assert.equal(response.status, 200);
    }
    const summaryBefore = await fetch(app.base + "/api/ops/summary?minutes=60").then((r) => r.json());

    const first = await fetch(app.base + "/api/library/map");
    assert.equal(first.status, 200);
    const map = await first.json();
    assert.equal(map.ok, true);
    assert.equal(map.stats.briefs, 3);
    assert.equal(map.nodes.length, 3);
    assert.ok(map.clusters.length >= 1);
    assert.ok(map.edges.length >= 1);
    assert.ok(map.insights.length >= 1 && map.insights.length <= 3);
    for (const node of map.nodes) {
      assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y));
      assert.ok(node.x >= 0 && node.x <= 1 && node.y >= 0 && node.y <= 1);
      assert.ok(node.title.length > 0 && node.summary.length > 0);
      assert.ok(node.keywords.length >= 1);
    }
    for (const edge of map.edges) {
      assert.ok(edge.similarity > 0 && edge.similarity <= 1);
      assert.ok(Array.isArray(edge.shared));
    }
    const second = await fetch(app.base + "/api/library/map").then((r) => r.json());
    assert.deepEqual(second, map);

    const from = map.nodes[0].id;
    const to = map.nodes[2].id;
    const same = await fetch(`${app.base}/api/library/map/path?from=${encodeURIComponent(from)}&to=${encodeURIComponent(from)}`);
    assert.equal(same.status, 200);
    const sameBody = await same.json();
    assert.equal(sameBody.found, true);
    assert.deepEqual(sameBody.nodes, [from]);
    assert.equal(sameBody.steps, 0);

    const pathResponse = await fetch(`${app.base}/api/library/map/path?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    assert.equal(pathResponse.status, 200);
    const path = await pathResponse.json();
    assert.equal(path.ok, true);
    assert.equal(path.found, true);
    assert.equal(path.nodes[0], from);
    assert.equal(path.nodes[path.nodes.length - 1], to);
    assert.equal(path.steps, path.nodes.length - 1);
    assert.equal(path.edges.length, path.steps);
    assert.ok(path.edges.every((edge: { from: string; to: string }) => edge.from && edge.to));

    const unknown = await fetch(`${app.base}/api/library/map/path?from=${encodeURIComponent(from)}&to=br_missing`);
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).code, "brief_not_found");

    const summaryAfter = await fetch(app.base + "/api/ops/summary?minutes=60").then((r) => r.json());
    assert.equal(summaryAfter.requests, summaryBefore.requests);
    assert.equal(summaryAfter.cost_usd, summaryBefore.cost_usd);
  } finally {
    await app.close();
  }
});


test("library map API uses embeddings in hybrid mode when vectors are complete", async () => {
  const library = {
    briefs: [
      {
        id: "br_h1", title: "Alpha", summary: "alphaalpha uniqueone",
        bullets: ["alphabullet"], actions: ["alphaaction"],
        created_at: "2026-12-18T10:00:00.000Z", updated_at: "2026-12-18T10:00:00.000Z",
        vector: [1, 0, 0, 0],
      },
      {
        id: "br_h2", title: "Beta", summary: "betabeta uniquetwo",
        bullets: ["betabullet"], actions: ["betaaction"],
        created_at: "2026-12-18T10:01:00.000Z", updated_at: "2026-12-18T10:01:00.000Z",
        vector: [0.99, 0.05, 0, 0],
      },
      {
        id: "br_h3", title: "Gamma", summary: "gammagamma uniquethree",
        bullets: ["gammabullet"], actions: ["gammaaction"],
        created_at: "2026-12-18T10:02:00.000Z", updated_at: "2026-12-18T10:02:00.000Z",
        vector: [0, 1, 0, 0],
      },
    ],
  };
  const app = await startServer(18212, library);
  try {
    const map = await fetch(app.base + "/api/library/map").then((r) => r.json());
    assert.equal(map.method, "hybrid-tfidf-embeddings/deterministic-layout");
    assert.equal(map.stats.embeddings_ready, true);
    assert.equal(map.stats.embeddings_vectors, 3);
    assert.equal(map.stats.embeddings_total, 3);
    const edge = map.edges.find((item: { from: string; to: string }) =>
      (item.from === "br_h1" && item.to === "br_h2") || (item.from === "br_h2" && item.to === "br_h1"));
    assert.ok(edge);
    assert.ok(edge.similarity > 0.6);
    const path = await fetch(app.base + "/api/library/map/path?from=br_h1&to=br_h2").then((r) => r.json());
    assert.equal(path.found, true);
    assert.equal(path.steps, 1);
    assert.ok(path.edges[0].similarity > 0.6);
    assert.equal(path.edges[0].shared.length, 0);
  } finally {
    await app.close();
  }
});
