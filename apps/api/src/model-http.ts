// Один POST к OpenAI: лимит бюджета, глобальная квота, очередь, таймаут и
// один повтор на временные ошибки. Ключ и тело запроса не логируются.

import { checkServiceBudget } from "./limits.js";
import { modelQueue, QueueRejectedError } from "./model-queue.js";
import { consumePaidCall } from "./usage.js";

export type ModelHttpErrorKind =
  | "not_configured"
  | "budget_exhausted"
  | "global_limit"
  | "queue_full"
  | "queue_timeout"
  | "timeout"
  | "network"
  | "rate_limit"
  | "auth"
  | "invalid_request"
  | "server_error"
  | "http_error";

export type ModelHttpResult =
  | { ok: true; data: any; durationMs: number; retries: number; httpStatus: number; tier?: "standard" | "flex" }
  | {
      ok: false;
      error: string;
      errorKind: ModelHttpErrorKind;
      durationMs: number;
      retries: number;
      httpStatus?: number;
      retryAfterSec?: number;
    };

export class ModelError extends Error {
  readonly kind: ModelHttpErrorKind;
  readonly httpStatus: number;
  readonly retryAfterSec?: number;

  constructor(result: { error: string; errorKind: ModelHttpErrorKind; httpStatus?: number; retryAfterSec?: number }) {
    super(result.error);
    this.name = "ModelError";
    this.kind = result.errorKind;
    this.httpStatus = result.httpStatus ?? 503;
    this.retryAfterSec = result.retryAfterSec;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function secondsToUtcMidnight(): number {
  const now = new Date();
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((midnight - now.getTime()) / 1000));
}

function classifyHttpStatus(status: number): ModelHttpErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate_limit";
  if (status >= 500) return "server_error";
  if (status >= 400 && status < 500) return "invalid_request";
  return "http_error";
}

function isTransient(kind: ModelHttpErrorKind): boolean {
  return kind === "rate_limit" || kind === "server_error" || kind === "network" || kind === "timeout";
}

export function responseTier(serviceTier: unknown): "standard" | "flex" {
  return serviceTier === "flex" ? "flex" : "standard";
}

export async function postOpenAI(
  path: string,
  body: unknown,
  timeoutMs: number,
): Promise<ModelHttpResult> {
  const key = process.env.OPENAI_API_KEY;
  const started = Date.now();
  if (!key) {
    return {
      ok: false,
      error: "Модель не настроена: нет OPENAI_API_KEY.",
      errorKind: "not_configured",
      durationMs: 0,
      retries: 0,
      httpStatus: 503,
    };
  }

  const budget = await checkServiceBudget();
  if (!budget.ok) {
    return {
      ok: false,
      error: budget.message,
      errorKind: "budget_exhausted",
      durationMs: Date.now() - started,
      retries: 0,
      httpStatus: 429,
      retryAfterSec: budget.retry_after,
    };
  }

  const useQueue = path === "/responses";
  let release: (() => void) | null = null;
  if (useQueue) {
    try {
      release = await modelQueue.acquire();
    } catch (error) {
      const reason = error instanceof QueueRejectedError ? error.reason : "queue_full";
      const message =
        reason === "queue_timeout"
          ? "Сервис сейчас перегружен: запрос слишком долго ждал в очереди. Попробуйте ещё раз через несколько секунд."
          : "Сервис сейчас перегружен: очередь запросов заполнена. Попробуйте через несколько секунд.";
      return {
        ok: false,
        error: message,
        errorKind: reason,
        durationMs: Date.now() - started,
        retries: 0,
        httpStatus: 503,
        retryAfterSec: 3,
      };
    }
  }

  try {
    if (path === "/responses") {
      const limit = Number(process.env.DAILY_PAID_LIMIT || 5);
      if (!(await consumePaidCall(limit))) {
        return {
          ok: false,
          error: `Дневной лимит демо: ${limit} платных вызовов в сутки. Попробуйте завтра.`,
          errorKind: "global_limit",
          durationMs: Date.now() - started,
          retries: 0,
          httpStatus: 429,
          retryAfterSec: secondsToUtcMidnight(),
        };
      }
    }

    const maxRetries = Math.max(0, Math.floor(Number(process.env.MODEL_MAX_RETRIES ?? 1)));
    const retryDelayMs = Math.max(0, Number(process.env.MODEL_RETRY_DELAY_MS ?? 250));
    const effectiveTimeoutMs = Math.max(
      1,
      Number(process.env.MODEL_TIMEOUT_MS || (path === "/responses" ? 25_000 : timeoutMs)),
    );
    let attempt = 0;
    let lastError = "Неизвестная ошибка модели.";
    let lastKind: ModelHttpErrorKind = "network";
    const baseUrl = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "");
    const payloadTier = responseTier((body as Record<string, unknown> | null)?.service_tier);

    while (attempt <= maxRetries) {
      if (attempt > 0) await delay(retryDelayMs);
      try {
        const response = await fetch(`${baseUrl}${path}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${key}`,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(effectiveTimeoutMs),
        });
        const text = await response.text();
        let data: any = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = null;
        }
        if (response.ok && data) {
          return {
            ok: true,
            data,
            durationMs: Date.now() - started,
            retries: attempt,
            httpStatus: response.status,
            tier: payloadTier,
          };
        }
        const kind = classifyHttpStatus(response.status);
        const detail = text.replace(/\s+/g, " ").slice(0, 160);
        lastKind = kind;
        lastError = `Модель вернула ${response.status}: ${detail}`;
        if (!isTransient(kind) || attempt === maxRetries) {
          return {
            ok: false,
            error: lastError,
            errorKind: kind,
            durationMs: Date.now() - started,
            retries: attempt,
            httpStatus: response.status,
          };
        }
      } catch (error) {
        const isTimeout =
          error instanceof Error &&
          (error.name === "TimeoutError" ||
            error.name === "AbortError" ||
            /timeout|aborted/i.test(error.message));
        lastKind = isTimeout ? "timeout" : "network";
        lastError = isTimeout
          ? `Модель не ответила за ${Math.max(1, Math.round(effectiveTimeoutMs / 1000))} с. Попробуйте ещё раз.`
          : "Не удалось связаться с моделью. Проверьте соединение и попробуйте ещё раз.";
        if (attempt === maxRetries) {
          return {
            ok: false,
            error: lastError,
            errorKind: lastKind,
            durationMs: Date.now() - started,
            retries: attempt,
            httpStatus: lastKind === "timeout" ? 504 : 502,
          };
        }
      }
      attempt += 1;
    }
    return {
      ok: false,
      error: lastError,
      errorKind: lastKind,
      durationMs: Date.now() - started,
      retries: attempt,
      httpStatus: 502,
    };
  } finally {
    release?.();
  }
}
