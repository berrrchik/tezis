// Один POST к OpenAI с одним повтором на 429/5xx/сетевую ошибку.
// Не логирует ключ и тело запроса; возвращает только результат и телеметрию.

export type ModelHttpResult =
  | { ok: true; data: any; durationMs: number; retries: number; httpStatus: number }
  | { ok: false; error: string; durationMs: number; retries: number; httpStatus?: number };

const MAX_RETRIES = 1;
const RETRY_DELAY_MS = Number(process.env.MODEL_RETRY_DELAY_MS || 250);

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function postOpenAI(
  path: string,
  body: unknown,
  timeoutMs: number,
): Promise<ModelHttpResult> {
  const key = process.env.OPENAI_API_KEY;
  const started = Date.now();
  if (!key) {
    return { ok: false, error: "Модель не настроена: нет OPENAI_API_KEY.", durationMs: 0, retries: 0 };
  }
  let attempt = 0;
  let lastError = "Неизвестная ошибка модели.";
  while (attempt <= MAX_RETRIES) {
    if (attempt > 0) await delay(RETRY_DELAY_MS);
    try {
      const baseUrl = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "");
      const response = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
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
        };
      }
      const detail = text.replace(/\s+/g, " ").slice(0, 160);
      lastError = `Модель вернула ${response.status}: ${detail}`;
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt === MAX_RETRIES) {
        return {
          ok: false,
          error: lastError,
          durationMs: Date.now() - started,
          retries: attempt,
          httpStatus: response.status,
        };
      }
    } catch (error) {
      lastError =
        error instanceof Error && error.message
          ? error.message.slice(0, 160)
          : "Сетевая ошибка модели.";
      if (attempt === MAX_RETRIES) {
        return { ok: false, error: lastError, durationMs: Date.now() - started, retries: attempt };
      }
    }
    attempt += 1;
  }
  return { ok: false, error: lastError, durationMs: Date.now() - started, retries: attempt };
}
