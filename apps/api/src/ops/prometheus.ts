// Клиент HTTP API Prometheus. В тестах и локально URL может быть не задан —
// тогда инструменты возвращают ok:false, а сводка считает метрики по журналу.

export type PromSample = { metric: Record<string, string>; value: string };

export type PromQueryResult =
  | { ok: true; resultType: string; samples: PromSample[] }
  | { ok: false; error: string };

export type PromAlert = {
  labels: Record<string, string>;
  annotations: Record<string, string>;
  state: string;
  value?: string;
};

export function prometheusUrl(): string {
  return (process.env.PROMETHEUS_URL || "").replace(/\/+$/, "");
}

async function getJson(path: string, timeoutMs = 4000): Promise<any> {
  const base = prometheusUrl();
  if (!base) throw new Error("PROMETHEUS_URL не настроен.");
  const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(timeoutMs) });
  const text = await response.text();
  if (!response.ok) throw new Error(`Prometheus вернул ${response.status}: ${text.slice(0, 120)}`);
  return JSON.parse(text);
}

export async function promQuery(query: string): Promise<PromQueryResult> {
  try {
    const data = await getJson(`/api/v1/query?query=${encodeURIComponent(query)}`);
    if (data?.status !== "success") {
      return { ok: false, error: String(data?.error || "Prometheus вернул ошибку.") };
    }
    const result = Array.isArray(data?.data?.result) ? data.data.result : [];
    const samples: PromSample[] = result.slice(0, 25).map((item: any) => ({
      metric: item.metric || {},
      value: Array.isArray(item.value) ? String(item.value[1]) : String(item.value ?? ""),
    }));
    return { ok: true, resultType: String(data?.data?.resultType || "unknown"), samples };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message.slice(0, 180) : "Prometheus недоступен.",
    };
  }
}

export async function promScalar(query: string): Promise<number | null> {
  const result = await promQuery(query);
  if (!result.ok || !result.samples.length) return null;
  const value = Number(result.samples[0].value);
  return Number.isFinite(value) ? value : null;
}

export async function promAlerts(): Promise<{ ok: true; alerts: PromAlert[] } | { ok: false; error: string }> {
  try {
    const data = await getJson("/api/v1/alerts", 4000);
    if (data?.status !== "success") {
      return { ok: false, error: String(data?.error || "Prometheus вернул ошибку.") };
    }
    const alerts = Array.isArray(data?.data?.alerts)
      ? data.data.alerts.map((item: any) => ({
          labels: item.labels || {},
          annotations: item.annotations || {},
          state: String(item.state || "unknown"),
          value: item.value === undefined ? undefined : String(item.value),
        }))
      : [];
    return { ok: true, alerts };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message.slice(0, 180) : "Prometheus недоступен.",
    };
  }
}
