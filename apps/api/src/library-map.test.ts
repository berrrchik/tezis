import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLibraryMap, findLibraryPath } from "./library-map.js";
import type { BriefRecord } from "./library.js";

function brief(
  id: string,
  title: string,
  summary: string,
  bullets: string[],
  actions: string[],
  at = `2026-12-18T10:00:0${id.slice(-1)}.000Z`,
): BriefRecord {
  return {
    id,
    title,
    summary,
    bullets,
    actions,
    created_at: at,
    updated_at: at,
    vector: [],
  };
}

const RECORDS = [
  brief(
    "br_rag",
    "RAG и цитаты",
    "Поиск по конспектам использует эмбеддинги и цитаты, а ответ опирается на найденный контекст.",
    ["Гибридный поиск объединяет векторы и точные слова.", "Проверка источников важна для цитат.", "Контекст ограничивает ответ."],
    ["Проверить цитаты по источникам.", "Ограничить выдачу top-k.", "Хранить источник рядом с тезисом."],
  ),
  brief(
    "br_hybrid",
    "Гибридный поиск",
    "Поиск объединяет эмбеддинги, точные слова и ранжирование, чтобы найти конспект по вопросу.",
    ["Векторы дают смысл, слова — точность.", "Выдача ограничена top-k.", "Контекст помогает ранжированию."],
    ["Настроить веса поиска.", "Проверить выдачу на вопросах.", "Сравнить с лексическим поиском."],
  ),
  brief(
    "br_ops",
    "Очередь и лимиты",
    "Очередь ограничивает параллельные вызовы, а лимиты и бюджет защищают сервис от перегрузки.",
    ["Два активных вызова и два ждут в очереди.", "Лишние запросы получают 503.", "Бюджет и лимиты считаются за сутки."],
    ["Проверить очередь под нагрузкой.", "Настроить лимиты пользователя.", "Следить за бюджетом."],
  ),
  brief(
    "br_cache",
    "Кэш ответов",
    "Кэш хранит повторные ответы и экономит бюджет, а временные ошибки повторяются один раз.",
    ["TTL-кэш не тратит лимит модели.", "Повторы помогают при ошибках сети.", "Бюджет экономится на повторах."],
    ["Проверить попадания в кэш.", "Сравнить расход до и после.", "Следить за TTL."],
  ),
  brief(
    "br_monitor",
    "Мониторинг сервиса",
    "Метрики показывают расход, задержку и ошибки, а алерты приходят в Telegram и ленту наблюдателя.",
    ["Prometheus считает запросы и ошибки.", "Grafana показывает графики за час.", "Алерты дублируются в Telegram."],
    ["Проверить графики после релиза.", "Настроить алерты.", "Смотреть долю ошибок."],
  ),
];

test("empty library map and path", () => {
  const map = buildLibraryMap([]);
  assert.equal(map.stats.briefs, 0);
  assert.deepEqual(map.nodes, []);
  assert.deepEqual(map.edges, []);
  assert.deepEqual(map.clusters, []);
  assert.deepEqual(map.insights, []);
  assert.equal(map.method, "tfidf-cosine/deterministic-layout");
  const path = findLibraryPath([], "a", "b");
  assert.equal(path.found, false);
  assert.equal(path.code, "brief_not_found");
  assert.equal(path.steps, 0);
});

test("single and identical records are safe and finite", () => {
  const one = buildLibraryMap([RECORDS[0]]);
  assert.equal(one.nodes.length, 1);
  assert.equal(one.clusters.length, 1);
  assert.equal(one.edges.length, 0);
  assert.ok(Number.isFinite(one.nodes[0].x) && Number.isFinite(one.nodes[0].y));
  assert.ok(one.nodes[0].x >= 0 && one.nodes[0].x <= 1);
  assert.ok(one.nodes[0].y >= 0 && one.nodes[0].y <= 1);
  const same = findLibraryPath([RECORDS[0]], "br_rag", "br_rag");
  assert.equal(same.found, true);
  assert.deepEqual(same.nodes, ["br_rag"]);
  assert.equal(same.steps, 0);
  assert.deepEqual(same.edges, []);
  const missing = findLibraryPath([RECORDS[0]], "br_rag", "nope");
  assert.equal(missing.found, false);
  assert.equal(missing.code, "brief_not_found");

  const identical = [
    brief("br_i1", "Один и тот же текст", "Повторяем одинаковые слова и тезисы.", ["Слова повторяются.", "Тезисы одинаковые.", "Текст совпадает."], ["Проверить.", "Повторить.", "Сравнить."]),
    brief("br_i2", "Один и тот же текст", "Повторяем одинаковые слова и тезисы.", ["Слова повторяются.", "Тезисы одинаковые.", "Текст совпадает."], ["Проверить.", "Повторить.", "Сравнить."]),
  ];
  const map = buildLibraryMap(identical);
  assert.equal(map.nodes.length, 2);
  for (const node of map.nodes) {
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y));
    assert.ok(node.x >= 0 && node.x <= 1 && node.y >= 0 && node.y <= 1);
  }
  assert.ok(map.edges.length <= 1);
  assert.ok(map.clusters.every((cluster) => cluster.size > 0 && cluster.label.length > 0));
});

test("map is deterministic and builds valid themes, edges, insights", () => {
  const first = buildLibraryMap(RECORDS);
  const second = buildLibraryMap([...RECORDS].reverse());
  assert.deepEqual(first, second);
  assert.equal(first.stats.briefs, RECORDS.length);
  assert.equal(first.nodes.length, RECORDS.length);
  assert.equal(first.stats.edges, first.edges.length);
  assert.equal(first.stats.clusters, first.clusters.length);
  assert.equal(first.clusters.reduce((sum, cluster) => sum + cluster.size, 0), RECORDS.length);
  assert.ok(first.clusters.length >= 1 && first.clusters.length <= 6);
  const ids = new Set(first.nodes.map((node) => node.id));
  assert.equal(ids.size, RECORDS.length);
  for (const node of first.nodes) {
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y));
    assert.ok(node.x >= 0 && node.x <= 1 && node.y >= 0 && node.y <= 1);
    assert.ok(node.cluster >= 0 && node.cluster < first.clusters.length);
    assert.ok(node.keywords.length >= 1);
    assert.equal(typeof node.summary, "string");
  }
  for (const edge of first.edges) {
    assert.ok(ids.has(edge.from) && ids.has(edge.to));
    assert.notEqual(edge.from, edge.to);
    assert.ok(edge.similarity > 0 && edge.similarity <= 1);
    assert.ok(Array.isArray(edge.shared));
    assert.equal(typeof edge.same_cluster, "boolean");
  }
  for (const cluster of first.clusters) {
    assert.ok(cluster.label.length > 0);
    assert.ok(cluster.keywords.length >= 1);
    assert.ok(cluster.size > 0);
  }
  assert.ok(first.insights.length >= 1 && first.insights.length <= 3);
  for (const insight of first.insights) {
    assert.ok(["bridge", "pair", "isolated", "cluster"].includes(insight.kind));
    assert.ok(insight.text.length > 0);
    assert.ok(insight.node_ids.every((id) => ids.has(id)));
  }
  assert.ok(first.edges.some((edge) => !edge.same_cluster), "ожидается хотя бы одна связь между темами");
});

test("path finds chain, same id and handles no path", () => {
  const map = buildLibraryMap(RECORDS);
  const found = findLibraryPath(RECORDS, "br_rag", "br_cache");
  assert.equal(found.found, true);
  assert.equal(found.nodes[0], "br_rag");
  assert.equal(found.nodes[found.nodes.length - 1], "br_cache");
  assert.equal(found.steps, found.nodes.length - 1);
  assert.equal(found.edges.length, found.steps);
  for (const edge of found.edges) {
    assert.ok(map.nodes.some((node) => node.id === edge.from));
    assert.ok(map.nodes.some((node) => node.id === edge.to));
    assert.ok(edge.similarity > 0);
    assert.ok(edge.shared.length >= 1);
  }
  const unknown = findLibraryPath(RECORDS, "br_rag", "br_missing");
  assert.equal(unknown.found, false);
  assert.equal(unknown.code, "brief_not_found");

  const disjoint = [
    brief("br_a", "Альфа", "Альфа бета гамма дельта.", ["Альфа бета гамма.", "Гамма дельта.", "Альфа дельта."], ["Альфа.", "Бета.", "Гамма."]),
    brief("br_b", "Эпсилон", "Эпсилон дзета эта тета.", ["Эпсилон дзета эта.", "Эта тета.", "Дзета тета."], ["Эпсилон.", "Дзета.", "Эта."]),
  ];
  const none = findLibraryPath(disjoint, "br_a", "br_b");
  assert.equal(none.found, false);
  assert.match(none.message || "", /не нашлось|общих тем/i);
  assert.deepEqual(none.nodes, []);
});

test("case, punctuation and ё normalize deterministically", () => {
  const upper = RECORDS.map((record) => ({
    ...record,
    title: record.title.toUpperCase().replace(/ё/g, "Ё"),
  }));
  const lower = buildLibraryMap(RECORDS);
  const upperMap = buildLibraryMap(upper);
  assert.deepEqual(upperMap.nodes.map((n) => [n.id, n.cluster, n.x, n.y]), lower.nodes.map((n) => [n.id, n.cluster, n.x, n.y]));
  assert.deepEqual(upperMap.edges, lower.edges);
});
