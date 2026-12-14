import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TEXT = (
  "Локальная модель работает на устройстве пользователя и не отправляет данные " +
  "внешнему провайдеру. Контекст ограничен, поэтому длинные документы надо " +
  "сокращать. Для проверки гипотез нужен одинаковый набор вопросов и несколько " +
  "повторов. Нельзя сравнивать модели по одному удачному ответу."
);

async function startServer() {
  const dataDir = await mkdtemp(join(tmpdir(), "tezis-test-"));
  const child = spawn(process.execPath, ["dist/server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: "18080",
      MOCK_AI: "1",
      DATA_DIR: dataDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("server timeout")), 5000);
    child.stdout.on("data", (chunk) => {
      if (String(chunk).includes("tezis api")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on("exit", (code) => reject(new Error(`server exited ${code}`)));
  });
  return {
    child,
    dataDir,
    close: async () => {
      child.kill("SIGTERM");
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

test("health, validation, brief and cache", async () => {
  const server = await startServer();
  try {
    const health = await fetch("http://127.0.0.1:18080/api/health");
    assert.equal(health.status, 200);
    assert.equal((await health.json()).mock, true);

    const short = await fetch("http://127.0.0.1:18080/api/brief", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "коротко" }),
    });
    assert.equal(short.status, 400);

    const first = await fetch("http://127.0.0.1:18080/api/brief", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: TEXT }),
    });
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    assert.equal(firstBody.cached, false);
    assert.equal(firstBody.bullets.length, 3);
    assert.equal(firstBody.actions.length, 3);

    const second = await fetch("http://127.0.0.1:18080/api/brief", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: TEXT }),
    });
    assert.equal(second.status, 200);
    assert.equal((await second.json()).cached, true);
  } finally {
    await server.close();
  }
});
