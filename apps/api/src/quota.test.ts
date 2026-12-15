import { test } from "node:test";
import assert from "node:assert/strict";
import { canSpend, consume, normalizeUsage, todayUTC } from "./quota.js";

test("quota resets on a new day and stops at limit", () => {
  const today = "2026-12-15";
  assert.deepEqual(normalizeUsage({ date: "2026-12-14", count: 5 }, today), { date: today, count: 0 });
  let usage = normalizeUsage({ date: today, count: 4 }, today);
  assert.equal(canSpend(usage, 5), true);
  usage = consume(usage);
  assert.equal(usage.count, 5);
  assert.equal(canSpend(usage, 5), false);
  assert.equal(consume(usage).count, 6);
  assert.equal(todayUTC(new Date("2026-12-15T23:59:00Z")), today);
});
