/** Единый контракт API «Тезис». Этот файл — источник TS-типов. */
export const LIMITS = { minChars: 200, maxChars: 6000 } as const;

export type BriefRequest = { text: string };

export type BriefResponse = {
  id: string;
  title: string;
  summary: string;
  bullets: string[];
  actions: string[];
  model: string;
  cached: boolean;
};

export type ErrorResponse = { error: string };

export function validateBriefRequest(value: unknown):
  | { ok: true; value: BriefRequest }
  | { ok: false; error: string } {
  if (typeof value !== "object" || value === null) {
    return { ok: false, error: "Ожидается JSON-объект." };
  }
  const text = (value as { text?: unknown }).text;
  if (typeof text !== "string") {
    return { ok: false, error: "Поле text должно быть строкой." };
  }
  const clean = text.trim();
  if (clean.length < LIMITS.minChars) {
    return { ok: false, error: `Текст короче ${LIMITS.minChars} символов.` };
  }
  if (clean.length > LIMITS.maxChars) {
    return { ok: false, error: `Текст длиннее ${LIMITS.maxChars} символов.` };
  }
  return { ok: true, value: { text: clean } };
}

export function isBriefResponse(value: unknown): value is BriefResponse {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.id === "string" &&
    typeof item.title === "string" &&
    typeof item.summary === "string" &&
    Array.isArray(item.bullets) &&
    item.bullets.every((line) => typeof line === "string") &&
    Array.isArray(item.actions) &&
    item.actions.every((line) => typeof line === "string") &&
    typeof item.model === "string" &&
    typeof item.cached === "boolean"
  );
}
