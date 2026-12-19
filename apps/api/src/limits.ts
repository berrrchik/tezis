import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getDailyTotals, recordLimitRejection } from "./metrics.js";
import { todayUTC } from "./quota.js";

const DATA_DIR = process.env.DATA_DIR || "./data";
const FILE = join(DATA_DIR, "user-limits.json");
const SAVE_CHAIN: { current: Promise<void> } = { current: Promise.resolve() };

type LimitState = { date: string; counts: Record<string, number> };
let state: LimitState = { date: todayUTC(), counts: {} };
let ready: Promise<void> | null = null;

export function userDailyLimit(): number {
  const value = Number(process.env.USER_DAILY_LIMIT || 10);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 10;
}

export function retryAfterSeconds(now = Date.now()): number {
  const date = new Date(now);
  const midnight = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
  return Math.max(1, Math.ceil((midnight - now) / 1000));
}

export function resetAtUTC(now = Date.now()): string {
  const date = new Date(now);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1)).toISOString();
}

export function userHash(ip: string, day = todayUTC()): string {
  return createHash("sha256").update(`${day}:${ip}`).digest("hex").slice(0, 32);
}

async function load(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await mkdir(DATA_DIR, { recursive: true });
      try {
        const parsed = JSON.parse(await readFile(FILE, "utf8")) as Partial<LimitState>;
        state = {
          date: typeof parsed.date === "string" ? parsed.date : todayUTC(),
          counts: parsed.counts && typeof parsed.counts === "object" ? parsed.counts : {},
        };
      } catch {
        state = { date: todayUTC(), counts: {} };
      }
    })();
  }
  await ready;
  if (state.date !== todayUTC()) state = { date: todayUTC(), counts: {} };
}

function save(): Promise<void> {
  SAVE_CHAIN.current = SAVE_CHAIN.current
    .then(async () => {
      const tmp = `${FILE}.tmp`;
      await writeFile(tmp, JSON.stringify(state), "utf8");
      await rename(tmp, FILE);
    })
    .catch(() => undefined);
  return SAVE_CHAIN.current;
}

export type UserReserveResult =
  | { ok: true; remaining: number; limit: number }
  | { ok: false; code: "user_limit"; limit: number; remaining: 0; retry_after: number; reset_at: string };

export async function checkUserRequest(rawIp: string): Promise<UserReserveResult> {
  await load();
  const limit = userDailyLimit();
  const key = userHash(rawIp);
  const used = Number(state.counts[key] || 0);
  if (used >= limit) {
    recordLimitRejection("user_limit");
    return {
      ok: false,
      code: "user_limit",
      limit,
      remaining: 0,
      retry_after: retryAfterSeconds(),
      reset_at: resetAtUTC(),
    };
  }
  return { ok: true, remaining: Math.max(0, limit - used), limit };
}

export async function reserveUserRequest(rawIp: string): Promise<UserReserveResult> {
  await load();
  const limit = userDailyLimit();
  const key = userHash(rawIp);
  const used = Number(state.counts[key] || 0);
  if (used >= limit) {
    recordLimitRejection("user_limit");
    return {
      ok: false,
      code: "user_limit",
      limit,
      remaining: 0,
      retry_after: retryAfterSeconds(),
      reset_at: resetAtUTC(),
    };
  }
  state.counts[key] = used + 1;
  await save();
  return { ok: true, remaining: Math.max(0, limit - used - 1), limit };
}

export type BudgetCheck =
  | { ok: true; spent_usd: number; budget_usd: number; remaining_usd: number }
  | { ok: false; code: "service_budget"; spent_usd: number; budget_usd: number; retry_after: number; reset_at: string; message: string };

export async function checkServiceBudget(): Promise<BudgetCheck> {
  const daily = await getDailyTotals();
  const reserve = Math.max(0, Number(process.env.BUDGET_RESERVE_USD ?? 0.0001));
  if (daily.cost_usd + reserve > daily.budget_usd) {
    recordLimitRejection("service_budget");
    return {
      ok: false,
      code: "service_budget",
      spent_usd: daily.cost_usd,
      budget_usd: daily.budget_usd,
      retry_after: retryAfterSeconds(),
      reset_at: resetAtUTC(),
      message: `Дневной бюджет сервиса исчерпан ($${daily.budget_usd.toFixed(2)} в сутки). Кэшированные ответы продолжают работать; попробуйте после 00:00 UTC.`,
    };
  }
  return {
    ok: true,
    spent_usd: daily.cost_usd,
    budget_usd: daily.budget_usd,
    remaining_usd: Math.max(0, daily.budget_usd - daily.cost_usd),
  };
}
