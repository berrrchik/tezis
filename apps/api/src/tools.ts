import {
  countBriefs,
  createBrief,
  deleteBrief,
  getBrief,
  listBriefs,
  searchBriefs,
  summaryOf,
  updateBrief,
} from "./library.js";

export const MUTATING = new Set(["create_brief", "update_brief", "delete_brief"]);

export const TOOL_DEFS = [
  {
    type: "function",
    name: "search_briefs",
    description: "RAG-поиск по сохранённым конспектам. Возвращает id, заголовок, фрагмент и оценку.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Поисковый запрос" },
        limit: { type: "integer", description: "Сколько результатов, 1-5" },
      },
      required: ["query"],
    },
  },
  {
    type: "function",
    name: "list_briefs",
    description: "Список конспектов с фильтром по дате создания (ISO).",
    parameters: {
      type: "object",
      properties: {
        limit: { type: "integer" },
        from: { type: "string", description: "ISO дата, не раньше" },
        to: { type: "string", description: "ISO дата, не позже" },
      },
    },
  },
  {
    type: "function",
    name: "count_briefs",
    description: "Посчитать конспекты: все или содержащие слова запроса.",
    parameters: {
      type: "object",
      properties: { query: { type: "string" } },
    },
  },
  {
    type: "function",
    name: "get_brief",
    description: "Получить полный конспект по id.",
    parameters: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
  {
    type: "function",
    name: "create_brief",
    description: "Создать конспект в библиотеке. Требует подтверждения пользователя.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        summary: { type: "string" },
        bullets: { type: "array", items: { type: "string" } },
        actions: { type: "array", items: { type: "string" } },
      },
      required: ["title", "summary", "bullets", "actions"],
    },
  },
  {
    type: "function",
    name: "update_brief",
    description: "Изменить заголовок или резюме конспекта. Требует подтверждения.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        summary: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    type: "function",
    name: "delete_brief",
    description: "Удалить конспект по id. Требует подтверждения.",
    parameters: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
];

function text(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`Поле ${name} обязательно.`);
  return value.trim();
}

export async function executeTool(name: string, args: Record<string, unknown>) {
  try {
    switch (name) {
      case "search_briefs": {
        const query = text(args.query, "query");
        const limit = Math.max(1, Math.min(5, Number(args.limit) || 3));
        const found = await searchBriefs(query, limit);
        return {
          ok: true,
          items: found.map((record) => ({
            id: record.id,
            title: record.title,
            excerpt: record.summary.slice(0, 240),
            created_at: record.created_at,
          })),
        };
      }
      case "list_briefs": {
        const found = await listBriefs(
          Number(args.limit) || 10,
          typeof args.from === "string" ? args.from : undefined,
          typeof args.to === "string" ? args.to : undefined,
        );
        return { ok: true, items: found.map(summaryOf) };
      }
      case "count_briefs": {
        const query = typeof args.query === "string" ? args.query.trim() : undefined;
        return { ok: true, count: await countBriefs(query || undefined) };
      }
      case "get_brief": {
        const record = await getBrief(text(args.id, "id"));
        return record ? { ok: true, brief: summaryOf(record) } : { ok: false, error: "brief_not_found" };
      }
      case "create_brief": {
        const brief = await createBrief({
          title: text(args.title, "title"),
          summary: text(args.summary, "summary"),
          bullets: Array.isArray(args.bullets) ? args.bullets.map(String) : [],
          actions: Array.isArray(args.actions) ? args.actions.map(String) : [],
        });
        return { ok: true, brief: summaryOf(brief) };
      }
      case "update_brief": {
        const id = text(args.id, "id");
        const patch = {
          title: typeof args.title === "string" ? args.title.trim() : undefined,
          summary: typeof args.summary === "string" ? args.summary.trim() : undefined,
        };
        const record = await updateBrief(id, patch);
        return record ? { ok: true, brief: summaryOf(record) } : { ok: false, error: "brief_not_found" };
      }
      case "delete_brief": {
        const deleted = await deleteBrief(text(args.id, "id"));
        return deleted ? { ok: true, deleted: true } : { ok: false, error: "brief_not_found" };
      }
      default:
        return { ok: false, error: "unknown_tool" };
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "tool_error" };
  }
}

export function previewTool(name: string, args: Record<string, unknown>): string {
  if (name === "update_brief") {
    const fields = [];
    if (args.title) fields.push(`заголовок → «${String(args.title)}»`);
    if (args.summary) fields.push(`резюме → «${String(args.summary).slice(0, 60)}…»`);
    return `Изменить конспект ${String(args.id)}: ${fields.join(", ") || "без изменений"}`;
  }
  if (name === "create_brief") {
    return `Создать конспект «${String(args.title)}»`;
  }
  if (name === "delete_brief") {
    return `Удалить конспект ${String(args.id)}`;
  }
  return `${name} ${JSON.stringify(args)}`;
}
