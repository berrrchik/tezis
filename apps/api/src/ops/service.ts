import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { buildSummary, formatSummary } from "./summary.js";
import { promAlerts, prometheusUrl, type PromAlert } from "./prometheus.js";

export type FeedItem = {
  id: string;
  at: string;
  type: "report" | "alert";
  title: string;
  text: string;
  delivered: { telegram: boolean; webhook: boolean };
  delivery_error?: string;
};

type OpsState = {
  items: FeedItem[];
  cooldowns: Record<string, number>;
};

const MAX_FEED = 100;
let dataDir = process.env.DATA_DIR || "./data";
let stateFile = join(dataDir, "ops.json");
let state: OpsState = { items: [], cooldowns: {} };
let initPromise: Promise<void> | null = null;
let saveChain: Promise<void> = Promise.resolve();
let timers: Array<ReturnType<typeof setTimeout>> = [];

function reportPeriodMinutes(): number {
  const value = Number(process.env.OPS_REPORT_PERIOD_MIN || 60);
  return Number.isFinite(value) && value > 0 ? value : 60;
}

function alertCooldownMs(): number {
  const value = Number(process.env.OPS_ALERT_COOLDOWN_MIN || 30);
  return (Number.isFinite(value) && value > 0 ? value : 30) * 60_000;
}

export async function initOpsState(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      dataDir = process.env.DATA_DIR || "./data";
      stateFile = join(dataDir, "ops.json");
      await mkdir(dataDir, { recursive: true });
      try {
        const parsed = JSON.parse(await readFile(stateFile, "utf8")) as OpsState;
        state = {
          items: Array.isArray(parsed.items) ? parsed.items.slice(0, MAX_FEED) : [],
          cooldowns: parsed.cooldowns && typeof parsed.cooldowns === "object" ? parsed.cooldowns : {},
        };
      } catch {
        state = { items: [], cooldowns: {} };
      }
    })();
  }
  await initPromise;
}

function saveState(): Promise<void> {
  saveChain = saveChain
    .then(async () => {
      const temporary = `${stateFile}.tmp`;
      await writeFile(temporary, JSON.stringify(state, null, 2), "utf8");
      await rename(temporary, stateFile);
    })
    .catch(() => undefined);
  return saveChain;
}

async function sendTelegram(text: string): Promise<{ ok: boolean; error?: string; skipped?: boolean }> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return { ok: false, skipped: true, error: "Telegram не настроен" };
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 4000), disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    });
    const data = (await response.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
    if (response.ok && data?.ok) return { ok: true };
    return {
      ok: false,
      error: `telegram: HTTP ${response.status} ${String(data?.description || "").slice(0, 120)}`,
    };
  } catch (error) {
    return { ok: false, error: `telegram: ${error instanceof Error ? error.message.slice(0, 120) : "ошибка сети"}` };
  }
}

async function sendWebhook(payload: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
  const url = process.env.OPS_WEBHOOK_URL;
  if (!url) return { ok: false };
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8_000),
    });
    return response.ok ? { ok: true } : { ok: false, error: `webhook: HTTP ${response.status}` };
  } catch (error) {
    return { ok: false, error: `webhook: ${error instanceof Error ? error.message.slice(0, 80) : "ошибка сети"}` };
  }
}

async function deliver(type: "report" | "alert", title: string, text: string): Promise<FeedItem> {
  await initOpsState();
  const errors: string[] = [];
  const telegram = await sendTelegram(text);
  if (!telegram.ok && !telegram.skipped && telegram.error) errors.push(telegram.error);
  const webhook = await sendWebhook({ type, title, text, at: new Date().toISOString() });
  if (!webhook.ok && webhook.error) errors.push(webhook.error);
  const item: FeedItem = {
    id: randomUUID(),
    at: new Date().toISOString(),
    type,
    title,
    text,
    delivered: { telegram: telegram.ok, webhook: webhook.ok },
  };
  if (errors.length) item.delivery_error = errors.join("; ").slice(0, 240);
  state.items.unshift(item);
  state.items = state.items.slice(0, MAX_FEED);
  await saveState();
  return item;
}

export async function sendOpsReport(kind: "scheduled" | "manual" = "manual") {
  const minutes = reportPeriodMinutes();
  const summary = await buildSummary(minutes);
  const title = kind === "scheduled" ? "Плановая сводка" : "Сводка по запросу";
  const text = formatSummary(summary, title);
  const report = await deliver("report", title, text);
  return { report, summary };
}

function alertText(alert: PromAlert): string {
  const name = alert.labels.alertname || "Tezis";
  const severity = alert.labels.severity || "warning";
  const summary = alert.annotations.summary || name;
  const description = alert.annotations.description || "";
  const lines = [
    `Алерт Тезис · ${name} · ${severity}`,
    summary,
    ...(description ? [description] : []),
    ...(alert.value ? [`значение: ${alert.value}`] : []),
    `Время: ${new Date().toISOString().replace("T", " ").slice(0, 19)} UTC`,
  ];
  const text = lines.join("\n");
  return text.length > 3900 ? `${text.slice(0, 3890)}…` : text;
}

function alertKey(alert: PromAlert): string {
  return `${alert.labels.alertname || "alert"}:${alert.labels.severity || ""}`;
}

export async function pollAlertsOnce(): Promise<FeedItem[]> {
  await initOpsState();
  if (!prometheusUrl()) return [];
  const result = await promAlerts();
  if (!result.ok) return [];
  const now = Date.now();
  const sent: FeedItem[] = [];
  for (const alert of result.alerts) {
    if (alert.state !== "firing") continue;
    const key = alertKey(alert);
    if ((state.cooldowns[key] || 0) > now) continue;
    state.cooldowns[key] = now + alertCooldownMs();
    const item = await deliver("alert", `Алерт: ${alert.labels.alertname || "Tezis"}`, alertText(alert));
    sent.push(item);
  }
  if (sent.length) await saveState();
  return sent;
}

export async function listOpsFeed(limit = 30): Promise<FeedItem[]> {
  await initOpsState();
  const capped = Math.max(1, Math.min(MAX_FEED, Math.floor(limit || 30)));
  return state.items.slice(0, capped);
}

export function startOpsScheduler(): void {
  const intervalMsRaw = process.env.OPS_REPORT_INTERVAL_MS;
  const minuteMs = Number(process.env.OPS_REPORT_INTERVAL_MIN || 60) * 60_000;
  const reportMs = intervalMsRaw ? Number(intervalMsRaw) : minuteMs;
  const pollRaw = process.env.OPS_ALERT_POLL_MS;
  const pollMs = pollRaw ? Number(pollRaw) : Number(process.env.OPS_ALERT_POLL_SEC || 10) * 1000;

  if (Number.isFinite(reportMs) && reportMs > 0) {
    const timer = setInterval(() => {
      void sendOpsReport("scheduled").catch(() => undefined);
    }, reportMs);
    timer.unref?.();
    timers.push(timer);
  }
  if (prometheusUrl() && Number.isFinite(pollMs) && pollMs > 0) {
    const timer = setInterval(() => {
      void pollAlertsOnce().catch(() => undefined);
    }, pollMs);
    timer.unref?.();
    timers.push(timer);
    const initial = setTimeout(() => {
      void pollAlertsOnce().catch(() => undefined);
    }, Math.min(pollMs, 3000));
    initial.unref?.();
    timers.push(initial);
  }
}

export function stopOpsScheduler(): void {
  for (const timer of timers) clearInterval(timer);
  timers = [];
}
