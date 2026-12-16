import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

process.env.MODEL_RETRY_DELAY_MS = "1";
process.env.OPENAI_API_KEY = "test-key";
let calls = 0;
const server = createServer((req, res) => {
  calls += 1;
  if (req.url === "/v1/retry") {
    if (calls === 1) {
      res.writeHead(429, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "rate limit" } }));
    } else {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    }
    return;
  }
  res.writeHead(401, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: { message: "invalid_api_key" } }));
});
await new Promise<void>((resolve) => server.listen(19092, "127.0.0.1", resolve));
process.env.OPENAI_BASE_URL = "http://127.0.0.1:19092/v1";
const { postOpenAI } = await import("./model-http.js");

test("postOpenAI retries once on 429 and reports retries", async () => {
  calls = 0;
  const result = await postOpenAI("/retry", { test: true }, 5000);
  assert.equal(result.ok, true);
  assert.equal(result.retries, 1);
  assert.equal(calls, 2);
});

test("postOpenAI does not retry 401 and returns safe error", async () => {
  calls = 0;
  const result = await postOpenAI("/unauthorized", { test: true }, 5000);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.retries, 0);
    assert.equal(result.httpStatus, 401);
    assert.match(result.error, /401/);
    assert.match(result.error, /invalid_api_key/);
    assert.doesNotMatch(result.error, /test-key/);
  }
  assert.equal(calls, 1);
});

test.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
