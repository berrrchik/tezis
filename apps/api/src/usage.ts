import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { canSpend, consume, normalizeUsage, todayUTC, type Usage } from "./quota.js";

const DATA_DIR = process.env.DATA_DIR || "./data";
const FILE = join(DATA_DIR, "usage.json");
let state: Usage = { date: todayUTC(), count: 0 };
let ready = false;

async function load(): Promise<void> {
  if (ready) return;
  ready = true;
  try {
    await mkdir(DATA_DIR, { recursive: true });
    state = normalizeUsage(JSON.parse(await readFile(FILE, "utf8")), todayUTC());
  } catch {
    state = { date: todayUTC(), count: 0 };
  }
}

async function save(): Promise<void> {
  const tmp = `${FILE}.tmp`;
  await writeFile(tmp, JSON.stringify(state), "utf8");
  await rename(tmp, FILE);
}

export async function usageToday(): Promise<Usage> {
  await load();
  return normalizeUsage(state, todayUTC());
}

export async function consumePaidRequest(limit: number): Promise<boolean> {
  await load();
  const current = normalizeUsage(state, todayUTC());
  state = current;
  if (!canSpend(current, limit)) return false;
  state = consume(current);
  await save().catch(() => undefined);
  return true;
}
