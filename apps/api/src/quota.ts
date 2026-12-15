export type Usage = { date: string; count: number };

export function todayUTC(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function normalizeUsage(raw: unknown, today: string): Usage {
  if (typeof raw !== "object" || raw === null) {
    return { date: today, count: 0 };
  }
  const item = raw as { date?: unknown; count?: unknown };
  if (item.date !== today) return { date: today, count: 0 };
  const count = Number(item.count);
  return { date: today, count: Number.isFinite(count) && count > 0 ? Math.floor(count) : 0 };
}

export function canSpend(usage: Usage, limit: number): boolean {
  return usage.count < limit;
}

export function consume(usage: Usage): Usage {
  return { date: usage.date, count: usage.count + 1 };
}
