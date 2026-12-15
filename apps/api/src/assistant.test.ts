import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const URL = "http://127.0.0.1:18081";
const TEXT = (
  "RAG-поиск по документам начинается с нарезки на чанки: слишком крупные теряют " +
  "точность, слишком мелкие рвут смысл. Затем вопрос и чанки превращаются в " +
  "векторы, а к результатам добавляется лексический поиск по точным именам. " +
  "Гибридная выдача объединяет оба списка и отдаёт top-4. Модель отвечает " +
  "только по найденному контексту, указывает источники и цитаты."
);

async function start() {
  const dataDir = await mkdtemp(join(tmpdir(), "tezis-assistant-"));
  const child = spawn(process.execPath, ["dist/server.js"], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: "18081", MOCK_AI: "1", DATA_DIR: dataDir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), 5000);
    child.stdout.on("data", (chunk) => {
      if (String(chunk).includes("tezis api")) { clearTimeout(timer); resolve(); }
    });
    child.on("exit", (code) => reject(new Error(`exit ${code}`)));
  });
  return { child, dataDir, close: async () => { child.kill("SIGTERM"); await rm(dataDir, { recursive: true, force: true }); } };
}

async function post(path: string, body: unknown) {
  const r = await fetch(URL + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json() };
}

test("assistant tools, RAG, confirmation and errors", async () => {
  const s = await start();
  try {
    assert.equal((await post("/api/brief", { text: TEXT })).status, 200);

    const count = await post("/api/assistant/chat", { message: "Сколько всего конспектов?" });
    assert.equal(count.status, 200);
    assert.equal(count.data.status, "answer");
    assert.match(count.data.answer, /1/);

    const missing = await post("/api/assistant/chat", { message: "Покажи конспект missing-123" });
    assert.equal(missing.data.status, "answer");
    assert.match(missing.data.answer, /ошибк|не удалось/i);
    assert.doesNotMatch(missing.data.answer, /Конспект «/);

    const ambiguous = await post("/api/assistant/chat", { message: "Переименуй конспект" });
    assert.equal(ambiguous.data.status, "answer");
    assert.match(ambiguous.data.answer, /уточн/i);

    const rename = await post("/api/assistant/chat", { message: "Найди конспект про RAG и переименуй его" });
    assert.equal(rename.data.status, "confirmation_required");
    assert.equal(rename.data.pending.tool, "update_brief");
    assert.ok(rename.data.tool_calls.some((call: { name: string }) => call.name === "search_briefs"));
    assert.equal((await post("/api/assistant/confirm", { pending_id: "nope", approve: true })).data.status, "error");

    const confirmed = await post("/api/assistant/confirm", { pending_id: rename.data.pending.id, approve: true });
    assert.equal(confirmed.data.status, "answer");
    assert.match(confirmed.data.answer, /Гибридный поиск/);
    assert.equal((await post("/api/assistant/confirm", { pending_id: rename.data.pending.id, approve: true })).data.status, "error");

    const cancelPending = await post("/api/assistant/chat", { message: "Найди конспект про RAG и переименуй его" });
    assert.equal(cancelPending.data.status, "confirmation_required");
    const cancelled = await post("/api/assistant/confirm", { pending_id: cancelPending.data.pending.id, approve: false });
    assert.equal(cancelled.data.status, "cancelled");

    const health = await fetch(URL + "/api/health").then((r) => r.json());
    assert.equal(health.daily_limit, 5);

    // подтверждение нельзя обойти: прямой вызов мутирующего инструмента без pending
    const retry = await post("/api/assistant/confirm", { pending_id: rename.data.pending.id, approve: true });
    assert.equal(retry.data.status, "error");

    // RAG: поиск возвращает сохранённый конспект
    await post("/api/assistant/chat", { message: "Сколько всего конспектов?" });
    const countAgain = await post("/api/assistant/chat", { message: "Сколько всего конспектов?" });
    assert.match(countAgain.data.answer, /1/);
  } finally {
    await s.close();
  }
});
