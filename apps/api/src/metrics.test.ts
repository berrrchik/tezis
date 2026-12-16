import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = await mkdtemp(join(tmpdir(), "tezis-metrics-"));
process.env.DATA_DIR = dir;
process.env.OPS_DAILY_BUDGET_USD = "0.5";
const metrics = await import("./metrics.js");

test("pricing counts cached input and embeddings separately", () => {
  const usage = metrics.normalizeUsage({
    input_tokens: 1_000_000,
    input_tokens_details: { cached_tokens: 500_000 },
    output_tokens: 1_000_000,
    total_tokens: 2_000_000,
  });
  const cost = metrics.computeCostUsd(usage, "brief");
  assert.ok(Math.abs(cost - 0.555) < 1e-9, `cost=${cost}`);
  const emb = metrics.computeCostUsd(metrics.normalizeUsage({ prompt_tokens: 1_000_000 }), "embedding");
  assert.ok(Math.abs(emb - 0.02) < 1e-9, `embedding=${emb}`);
  assert.equal(metrics.normalizeUsage({ prompt_tokens: 10, cached_tokens: 99 }).cached_tokens, 10);
});

test("tracker writes journal, prometheus metrics and daily totals", async () => {
  try {
    const tracker = await metrics.startRequest("/api/test", "brief");
    tracker.addModelCall({
      model: "gpt-6-luna",
      usage: {
        input_tokens: 1000,
        input_tokens_details: { cached_tokens: 200 },
        output_tokens: 100,
        total_tokens: 1100,
      },
      durationMs: 120,
      retries: 1,
      status: "ok",
    });
    tracker.addToolCall("search_briefs", "ok");
    const record = await tracker.finish("ok", { httpStatus: 200 });
    assert.equal(record.calls, 1);
    assert.equal(record.retries, 1);
    assert.equal(record.tokens.total_tokens, 1100);
    assert.ok(Math.abs(record.cost_usd - 0.000132) < 1e-9, `cost=${record.cost_usd}`);
    assert.equal(record.tools[0].name, "search_briefs");

    const journal = await readFile(join(dir, "requests.jsonl"), "utf8");
    assert.match(journal, /"route":"\/api\/test"/);
    assert.doesNotMatch(journal, /1000.*секрет/i);

    const metricsText = (await metrics.renderMetrics()).body;
    assert.match(metricsText, /tezis_model_calls_total\{route="\/api\/test",kind="brief",model="gpt-6-luna",status="ok"\} 1/);
    assert.match(metricsText, /tezis_model_tokens_total\{route="\/api\/test",kind="brief",model="gpt-6-luna",type="input"\} 1000/);
    assert.match(metricsText, /tezis_tool_calls_total\{tool="search_briefs",status="ok"\} 1/);
    assert.match(metricsText, /tezis_requests_total\{route="\/api\/test",kind="brief",status="ok"\} 1/);
    assert.match(metricsText, /tezis_daily_cost_usd 0\.000132/);
    assert.match(metricsText, /tezis_daily_budget_usd 0\.5/);

    const recent = await metrics.getRequests({ minutes: 5, sort: "cost" });
    assert.equal(recent[0].route, "/api/test");
    const totals = await metrics.getDailyTotals();
    assert.equal(totals.requests, 1);
    assert.equal(totals.errors, 0);
    assert.ok(totals.cost_usd > 0);

    const bad = await metrics.startRequest("/api/bad", "brief");
    bad.addModelCall({ model: "gpt-6-luna", usage: metrics.zeroUsage(), durationMs: 1, status: "error", error: "test" });
    await bad.finish("error", { httpStatus: 502, error: "test" });
    const afterError = (await metrics.renderMetrics()).body;
    assert.match(afterError, /tezis_recent_errors 1/);
    assert.match(afterError, /tezis_recent_requests 2/);
    assert.match(afterError, /tezis_hour_error_rate 0\.5/);
    assert.match(afterError, /tezis_hour_cost_usd\{route="\/api\/test"\}/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
