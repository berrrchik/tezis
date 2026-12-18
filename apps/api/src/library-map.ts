// Карта знаний «Тезиса»: локальный TF-IDF, темы, связи, детерминированная
// раскладка и маршрут между конспектами. Без сети, без случайности и без
// платных вызовов — считается из уже сохранённой библиотеки.

import type { BriefRecord } from "./library.js";

export type MapNode = {
  id: string;
  title: string;
  summary: string;
  created_at: string;
  updated_at: string;
  cluster: number;
  x: number;
  y: number;
  degree: number;
  keywords: string[];
};

export type MapEdge = {
  from: string;
  to: string;
  similarity: number;
  shared: string[];
  same_cluster: boolean;
};

export type MapCluster = {
  id: number;
  label: string;
  size: number;
  keywords: string[];
};

export type MapInsight = {
  kind: "bridge" | "pair" | "isolated" | "cluster";
  text: string;
  node_ids: string[];
};

export type LibraryMap = {
  method: string;
  stats: {
    briefs: number;
    edges: number;
    clusters: number;
    isolated: number;
    embeddings_ready: boolean;
    embeddings_vectors: number;
    embeddings_total: number;
  };
  nodes: MapNode[];
  edges: MapEdge[];
  clusters: MapCluster[];
  insights: MapInsight[];
};

export type PathEdge = {
  from: string;
  to: string;
  similarity: number;
  shared: string[];
};

export type LibraryPath = {
  found: boolean;
  from: string;
  to: string;
  nodes: string[];
  edges: PathEdge[];
  steps: number;
  message?: string;
  code?: "brief_not_found";
};

const STOPWORDS = new Set([
  "что", "как", "про", "для", "или", "это", "все", "если", "при", "над", "под",
  "без", "так", "его", "она", "они", "оно", "был", "была", "были", "было",
  "будет", "быть", "можно", "нужно", "надо", "после", "перед", "через",
  "чтобы", "когда", "где", "еще", "уже", "только", "сами", "самый", "очень",
  "более", "менее", "также", "такой", "такая", "такое", "такие", "свой",
  "своя", "свои", "этот", "эта", "эти", "того", "тому", "тем", "том", "чем",
  "кто", "кого", "кому", "чего", "наш", "наша", "наши", "ваш", "ваша", "ваши",
  "мой", "моя", "мои", "там", "тут", "сейчас", "всегда", "никогда", "один",
  "одна", "одно", "два", "две", "три", "четыре", "пять", "много", "мало",
  "другой", "другая", "другие", "который", "которая", "которые", "которого",
  "которой", "которых", "котором", "ли", "же", "бы", "не", "ни", "но", "да",
  "нет", "весь", "вся", "все", "того", "потому", "поэтому", "тогда", "тоже",
  "даже", "ведь", "вот", "между", "среди", "около", "вокруг", "именно",
  "например", "других", "другим", "другими", "может", "могут", "нужен",
  "нужна", "нужны", "сама", "само", "себя", "себе", "собой", "того", "каждый",
  "каждая", "каждое", "каждые", "чтобы", "пока", "раз", "раза", "этом", "этой",
  "этого", "этому", "этим", "этими", "их", "им", "ими", "он", "ее", "ей", "ею",
  "нас", "нам", "нами", "вас", "вам", "вами", "тебя", "тебе", "мне", "меня",
  "слишком", "начинается", "начинают", "начинать", "должен", "должна", "должно",
  "должны", "оставляет", "остаются", "берутся", "хранит", "получает", "выбирает",
  "работает", "отвечает", "позволяет", "помогает", "занимает", "считается",
  "кажется", "является", "нужны", "нужен", "нужна", "начинаются", "получить",
  "конспект", "конспекты", "конспекта", "конспектов", "конспектам", "конспектах", "конспектом",
  "сервис", "сервиса", "сервису", "сервисом", "сервисе", "сервисы", "сервисов", "сервисах",
  "тезис", "тезиса", "тезису", "тезисом", "тезисе", "тезисы", "тезисов", "тезисах",
  "отправляет", "отправляют", "работает", "работают", "получают", "получает",
  "выбирает", "выбирают", "отвечает", "отвечают", "проверяет", "проверяют",
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
  "will", "can", "not", "but", "have", "has", "had", "been", "into", "about",
  "your", "you", "our", "their", "its", "they", "them", "then", "than", "when",
  "where", "which", "who", "why", "how", "all", "any", "one", "two", "more",
  "most", "some", "such", "only", "also", "just", "very", "via", "using", "use",
  "used", "per", "out", "off", "its", "is", "to", "of", "in", "on", "at", "by",
  "as", "an", "or", "be", "do", "does", "did", "it", "we", "he", "she", "his",
  "her", "him", "no", "if", "so", "up", "my", "me", "our", "ours", "you", "yours",
]);

const RU_SUFFIXES = [
  "иями", "ями", "ами", "ией", "иях", "ями", "ов", "ев", "ий", "ый", "ой",
  "ая", "яя", "ое", "ее", "ые", "ие", "ую", "юю", "ом", "ем", "ам", "ям",
  "ах", "ях", "ть", "ти", "ся", "сь", "а", "я", "о", "е", "ы", "и", "у", "ю",
  "ь", "й",
].sort((a, b) => b.length - a.length);

const MIN_EDGE_SIMILARITY = 0.04;
const TOP_NEIGHBORS = 2;
const MAX_INSIGHTS = 3;
const MAX_SHARED = 3;
const SEMANTIC_WEIGHT = 0.65;

const METHOD_LEXICAL = "tfidf-cosine/deterministic-layout";
const METHOD_HYBRID = "hybrid-tfidf-embeddings/deterministic-layout";

type Doc = {
  record: BriefRecord;
  id: string;
  counts: Map<string, number>;
  weights: Map<string, number>;
  surface: Map<string, string>;
  titleStems: string[];
  titleSurface: Map<string, string>;
  keywords: string[];
};

function normalizeText(text: string): string {
  return text.toLowerCase().replace(/ё/g, "е");
}

function rawTokens(text: string): string[] {
  return normalizeText(text).match(/[a-zа-я0-9]{3,}/g) || [];
}

function stemToken(token: string): string {
  if (!/^[а-я]+$/.test(token)) return token;
  for (const suffix of RU_SUFFIXES) {
    if (token.endsWith(suffix) && token.length - suffix.length >= 3) {
      return token.slice(0, -suffix.length);
    }
  }
  return token;
}

function buildDocs(records: BriefRecord[]): Doc[] {
  const raw = records.map((record) => {
    const counts = new Map<string, number>();
    const surfaceCounts = new Map<string, Map<string, number>>();
    const titleStems: string[] = [];
    const titleSurface = new Map<string, string>();
    for (const token of rawTokens(record.title)) {
      if (STOPWORDS.has(token)) continue;
      const stem = stemToken(token);
      if (stem.length < 3 || titleStems.includes(stem)) continue;
      titleStems.push(stem);
      titleSurface.set(stem, token);
    }
    const parts: Array<[string, number]> = [[record.title, 2], [record.summary, 1]];
    for (const bullet of record.bullets || []) parts.push([bullet, 1]);
    for (const action of record.actions || []) parts.push([action, 1]);
    for (const [text, weight] of parts) {
      for (const token of rawTokens(text)) {
        if (STOPWORDS.has(token)) continue;
        const stem = stemToken(token);
        if (stem.length < 3) continue;
        counts.set(stem, (counts.get(stem) || 0) + weight);
        let surfaces = surfaceCounts.get(stem);
        if (!surfaces) {
          surfaces = new Map();
          surfaceCounts.set(stem, surfaces);
        }
        surfaces.set(token, (surfaces.get(token) || 0) + 1);
      }
    }
    const surface = new Map<string, string>();
    for (const [stem, surfaces] of surfaceCounts) {
      const best = [...surfaces.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
      surface.set(stem, best[0]);
    }
    return { record, counts, surface, titleStems, titleSurface };
  });

  const n = raw.length;
  const df = new Map<string, number>();
  for (const item of raw) {
    for (const stem of item.counts.keys()) df.set(stem, (df.get(stem) || 0) + 1);
  }

  return raw.map((item) => {
    const weights = new Map<string, number>();
    let norm = 0;
    for (const [stem, count] of item.counts) {
      const idf = Math.log((n + 1) / ((df.get(stem) || 0) + 1)) + 1;
      const weight = (1 + Math.log(count)) * idf;
      weights.set(stem, weight);
      norm += weight * weight;
    }
    const length = Math.sqrt(norm) || 1;
    for (const [stem, weight] of weights) weights.set(stem, weight / length);
    const sorted = [...weights.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([stem]) => stem);
    const keywords: string[] = [];
    const keywordStems = new Set<string>();
    for (const stem of item.titleStems) {
      if (keywordStems.has(stem)) continue;
      const value = item.titleSurface.get(stem) || item.surface.get(stem) || stem;
      if (!keywords.includes(value)) {
        keywords.push(value);
        keywordStems.add(stem);
      }
      if (keywords.length >= 3) break;
    }
    for (const stem of sorted) {
      if (keywords.length >= 3) break;
      if (keywordStems.has(stem)) continue;
      const value = item.surface.get(stem) || stem;
      if (!keywords.includes(value)) {
        keywords.push(value);
        keywordStems.add(stem);
      }
    }
    return {
      record: item.record,
      id: item.record.id,
      counts: item.counts,
      weights,
      surface: item.surface,
      titleStems: item.titleStems,
      titleSurface: item.titleSurface,
      keywords,
    };
  });
}

function cosineMaps(a: Map<string, number>, b: Map<string, number>): number {
  if (!a.size || !b.size) return 0;
  const first = a.size <= b.size ? a : b;
  const second = a.size <= b.size ? b : a;
  let dot = 0;
  for (const [key, value] of first) {
    const other = second.get(key);
    if (other) dot += value * other;
  }
  return dot;
}

function cosineWithNorm(a: Map<string, number>, b: Map<string, number>): number {
  if (!a.size || !b.size) return 0;
  let dot = 0;
  for (const [key, value] of a) {
    const other = b.get(key);
    if (other) dot += value * other;
  }
  let na = 0;
  for (const value of a.values()) na += value * value;
  let nb = 0;
  for (const value of b.values()) nb += value * value;
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

function sharedTerms(a: Doc, b: Doc, limit = MAX_SHARED): string[] {
  const common: Array<[string, number]> = [];
  for (const [stem, wa] of a.weights) {
    const wb = b.weights.get(stem);
    if (!wb) continue;
    common.push([stem, wa * wb]);
  }
  common.sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
  const out: string[] = [];
  for (const [stem] of common) {
    const value = a.surface.get(stem) || b.surface.get(stem) || stem;
    if (!out.includes(value)) out.push(value);
    if (out.length >= limit) break;
  }
  return out;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function normalizedEmbedding(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  const out: number[] = [];
  let norm = 0;
  for (const item of value) {
    if (typeof item !== "number" || !Number.isFinite(item)) return null;
    out.push(item);
    norm += item * item;
  }
  if (!(norm > 0)) return null;
  const length = Math.sqrt(norm);
  return out.map((item) => item / length);
}

function dotProduct(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0;
  let sum = 0;
  for (let index = 0; index < a.length; index += 1) sum += a[index] * b[index];
  return sum;
}

type PreparedModel = {
  docs: Doc[];
  lexical: number[][];
  similarity: number[][];
  semanticReady: boolean;
  embeddingsVectors: number;
  embeddingsTotal: number;
};

function prepareModel(records: BriefRecord[]): PreparedModel {
  const sorted = [...records].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  const docs = buildDocs(sorted);
  const n = docs.length;
  const lexical = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i += 1) {
    lexical[i][i] = 1;
    for (let j = i + 1; j < n; j += 1) {
      const similarity = cosineMaps(docs[i].weights, docs[j].weights);
      lexical[i][j] = similarity;
      lexical[j][i] = similarity;
    }
  }
  const embeddings = docs.map((doc) => normalizedEmbedding(doc.record.vector));
  const embeddingsVectors = embeddings.filter((item) => item !== null).length;
  const dimensions = new Set(embeddings.filter((item): item is number[] => item !== null).map((item) => item.length));
  const semanticReady = n > 0 && embeddingsVectors === n && dimensions.size === 1;
  const similarity = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i += 1) {
    similarity[i][i] = 1;
    for (let j = i + 1; j < n; j += 1) {
      let value = lexical[i][j];
      if (semanticReady) {
        const sem = Math.max(0, Math.min(1, dotProduct(embeddings[i] as number[], embeddings[j] as number[])));
        value = SEMANTIC_WEIGHT * sem + (1 - SEMANTIC_WEIGHT) * lexical[i][j];
      }
      similarity[i][j] = value;
      similarity[j][i] = value;
    }
  }
  return {
    docs,
    lexical,
    similarity,
    semanticReady,
    embeddingsVectors,
    embeddingsTotal: n,
  };
}

function clusterCenters(docs: Doc[], groups: number[][]): Array<Map<string, number>> {
  return groups.map((members) => {
    const sum = new Map<string, number>();
    for (const docIndex of members) {
      for (const [stem, weight] of docs[docIndex].weights) {
        sum.set(stem, (sum.get(stem) || 0) + weight);
      }
    }
    return sum;
  });
}

function clusterDocsBySimilarity(
  docs: Doc[],
  similarity: number[][],
): { assignments: number[]; groups: number[][] } {
  const n = docs.length;
  if (!n) return { assignments: [], groups: [] };
  const k = Math.min(6, Math.max(1, Math.round(Math.sqrt(n))));
  const medoids: number[] = [0];
  const used = new Set<number>([0]);
  while (medoids.length < k) {
    let bestIndex = -1;
    let bestDistance = -1;
    for (let index = 0; index < n; index += 1) {
      if (used.has(index)) continue;
      let nearest = 1;
      for (const medoid of medoids) nearest = Math.min(nearest, 1 - similarity[index][medoid]);
      if (nearest > bestDistance + 1e-12) {
        bestDistance = nearest;
        bestIndex = index;
      }
    }
    if (bestIndex < 0 || bestDistance <= 1e-9) break;
    used.add(bestIndex);
    medoids.push(bestIndex);
  }
  let assignments = new Array<number>(n).fill(0);
  for (let iteration = 0; iteration < 30; iteration += 1) {
    const next = new Array<number>(n).fill(0);
    for (let index = 0; index < n; index += 1) {
      let best = 0;
      let bestScore = -Infinity;
      for (let position = 0; position < medoids.length; position += 1) {
        const score = similarity[index][medoids[position]];
        if (score > bestScore + 1e-12) {
          bestScore = score;
          best = position;
        }
      }
      next[index] = best;
    }
    const nextMedoids = medoids.map((currentMedoid, position) => {
      let bestMember = currentMedoid;
      let bestScore = -Infinity;
      for (let index = 0; index < n; index += 1) {
        if (next[index] !== position) continue;
        let score = 0;
        for (let other = 0; other < n; other += 1) {
          if (other !== index && next[other] === position) score += similarity[index][other];
        }
        if (score > bestScore + 1e-12) {
          bestScore = score;
          bestMember = index;
        }
      }
      return bestMember;
    });
    const stable = next.every((value, index) => value === assignments[index]) &&
      nextMedoids.every((value, index) => value === medoids[index]);
    assignments = next;
    for (let index = 0; index < medoids.length; index += 1) medoids[index] = nextMedoids[index];
    if (stable) break;
  }
  const rawGroups = new Map<number, number[]>();
  assignments.forEach((position, index) => {
    const list = rawGroups.get(position) || [];
    list.push(index);
    rawGroups.set(position, list);
  });
  const groups = [...rawGroups.values()]
    .filter((members) => members.length > 0)
    .sort((a, b) => b.length - a.length || a[0] - b[0]);
  const remap = new Map<number, number>();
  assignments.forEach((position, index) => {
    groups.forEach((members, groupIndex) => {
      if (members.includes(index)) remap.set(position, groupIndex);
    });
  });
  return { assignments: assignments.map((position) => remap.get(position) ?? 0), groups };
}

type ClusterState = {
  assignments: number[];
  centers: Map<string, number>[];
  groups: number[][];
};

function clusterDocs(docs: Doc[]): ClusterState {
  const n = docs.length;
  if (!n) return { assignments: [], centers: [], groups: [] };
  const k = Math.min(6, Math.max(1, Math.round(Math.sqrt(n))));
  const centers: Array<Map<string, number>> = [new Map(docs[0].weights)];
  const used = new Set<number>([0]);

  // farthest-point инициализация: следующая тема — самый далёкий конспект
  while (centers.length < k) {
    let bestIndex = -1;
    let bestDistance = -1;
    for (let index = 0; index < n; index += 1) {
      if (used.has(index)) continue;
      let nearest = 1;
      for (const center of centers) {
        const similarity = cosineWithNorm(docs[index].weights, center);
        nearest = Math.min(nearest, 1 - similarity);
      }
      if (nearest > bestDistance + 1e-12) {
        bestDistance = nearest;
        bestIndex = index;
      }
    }
    if (bestIndex < 0 || bestDistance <= 1e-9) break;
    used.add(bestIndex);
    centers.push(new Map(docs[bestIndex].weights));
  }

  let assignments = new Array<number>(n).fill(0);
  for (let iteration = 0; iteration < 30; iteration += 1) {
    const next = new Array<number>(n).fill(0);
    for (let docIndex = 0; docIndex < n; docIndex += 1) {
      let best = 0;
      let bestScore = -Infinity;
      for (let centerIndex = 0; centerIndex < centers.length; centerIndex += 1) {
        const score = cosineWithNorm(docs[docIndex].weights, centers[centerIndex]);
        if (score > bestScore + 1e-12) {
          bestScore = score;
          best = centerIndex;
        }
      }
      next[docIndex] = best;
    }
    const sums = centers.map(() => new Map<string, number>());
    for (let docIndex = 0; docIndex < n; docIndex += 1) {
      const target = sums[next[docIndex]];
      for (const [stem, weight] of docs[docIndex].weights) {
        target.set(stem, (target.get(stem) || 0) + weight);
      }
    }
    for (let centerIndex = 0; centerIndex < centers.length; centerIndex += 1) {
      if (sums[centerIndex].size) centers[centerIndex] = sums[centerIndex];
    }
    const same = next.every((value, index) => value === assignments[index]);
    assignments = next;
    if (same) break;
  }

  // Убираем пустые кластеры и сортируем по размеру, чтобы цвета были стабильны.
  const rawGroups = new Map<number, number[]>();
  assignments.forEach((center, docIndex) => {
    const list = rawGroups.get(center) || [];
    list.push(docIndex);
    rawGroups.set(center, list);
  });
  const groups = [...rawGroups.entries()]
    .filter(([, members]) => members.length > 0)
    .sort((a, b) => b[1].length - a[1].length || a[1][0] - b[1][0])
    .map(([, members]) => members);
  const remap = new Map<number, number>();
  groups.forEach((members, newIndex) => {
    const oldCenter = assignments[members[0]];
    remap.set(oldCenter, newIndex);
  });
  assignments = assignments.map((center) => remap.get(center) ?? 0);

  const finalCenters = groups.map((members) => {
    const sum = new Map<string, number>();
    for (const docIndex of members) {
      for (const [stem, weight] of docs[docIndex].weights) {
        sum.set(stem, (sum.get(stem) || 0) + weight);
      }
    }
    return sum;
  });
  return { assignments, centers: finalCenters, groups };
}

type ClusterInfo = {
  label: string;
  keywords: string[];
};

function clusterInfo(docs: Doc[], groups: number[][], centers: Map<string, number>[]): ClusterInfo[] {
  const n = docs.length;
  if (!n) return [];
  const globalAvg = new Map<string, number>();
  for (const doc of docs) {
    for (const [stem, weight] of doc.weights) {
      globalAvg.set(stem, (globalAvg.get(stem) || 0) + weight / n);
    }
  }
  const usedLabels = new Set<string>();
  return groups.map((members, index) => {
    const surfaceCounts = new Map<string, Map<string, number>>();
    const titleStats = new Map<string, { count: number; weight: number }>();
    const titleSurfaces = new Map<string, string>();
    for (const docIndex of members) {
      const doc = docs[docIndex];
      for (const stem of doc.weights.keys()) {
        let surfaces = surfaceCounts.get(stem);
        if (!surfaces) {
          surfaces = new Map();
          surfaceCounts.set(stem, surfaces);
        }
        const value = doc.surface.get(stem) || stem;
        surfaces.set(value, (surfaces.get(value) || 0) + 1);
      }
      for (const stem of doc.titleStems) {
        const current = titleStats.get(stem) || { count: 0, weight: 0 };
        current.count += 1;
        current.weight += doc.weights.get(stem) || 0;
        titleStats.set(stem, current);
        if (!titleSurfaces.has(stem)) titleSurfaces.set(stem, doc.titleSurface.get(stem) || doc.surface.get(stem) || stem);
      }
    }
    const center = centers[index] || new Map<string, number>();
    const scores = [...center.entries()].map(([stem, weight]) => {
      const docCount = surfaceCounts.get(stem)?.size || 1;
      const avg = weight / Math.max(1, members.length);
      const base = globalAvg.get(stem) || 0;
      return { stem, score: avg - base + 0.0001 * docCount };
    }).sort((a, b) => b.score - a.score || a.stem.localeCompare(b.stem));
    const keywords: string[] = [];
    if (members.length === 1) {
      for (const value of docs[members[0]].keywords) {
        if (!keywords.includes(value)) keywords.push(value);
        if (keywords.length >= 2) break;
      }
    } else {
      const titleOrder = [...titleStats.entries()].sort((a, b) =>
        b[1].count - a[1].count ||
        b[1].weight - a[1].weight ||
        a[0].localeCompare(b[0]),
      );
      for (const [stem] of titleOrder) {
        const value = titleSurfaces.get(stem) || stem;
        if (!keywords.includes(value)) keywords.push(value);
        if (keywords.length >= 2) break;
      }
    }
    for (const { stem } of scores) {
      if (keywords.length >= 2) break;
      const surfaces = surfaceCounts.get(stem);
      if (!surfaces) continue;
      const best = [...surfaces.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
      if (!keywords.includes(best)) keywords.push(best);
    }
    if (!keywords.length) {
      for (const docIndex of members) {
        for (const value of docs[docIndex].keywords) {
          if (!keywords.includes(value)) keywords.push(value);
          if (keywords.length >= 2) break;
        }
        if (keywords.length >= 2) break;
      }
    }
    let label = keywords.join(" · ") || `тема ${index + 1}`;
    let suffix = 2;
    const baseLabel = label;
    while (usedLabels.has(label)) {
      label = `${baseLabel} ${suffix}`;
      suffix += 1;
    }
    usedLabels.add(label);
    return { label, keywords };
  });
}

function anchorsFor(k: number): Array<[number, number]> {
  if (k <= 1) return [[0.5, 0.5]];
  if (k === 2) return [[0.28, 0.5], [0.72, 0.5]];
  const radius = 0.31;
  const start = k === 3 ? -Math.PI / 2 : -3 * Math.PI / 4;
  const out: Array<[number, number]> = [];
  for (let index = 0; index < k; index += 1) {
    const angle = start + (index * 2 * Math.PI) / k;
    out.push([0.5 + radius * Math.cos(angle), 0.5 + radius * Math.sin(angle)]);
  }
  return out;
}

function layoutDocs(docs: Doc[], assignments: number[], groups: number[][], edges: Array<{ from: string; to: string; similarity: number }>): Map<string, { x: number; y: number }> {
  const n = docs.length;
  const positions = new Map<string, { x: number; y: number }>();
  if (!n) return positions;
  if (n === 1) {
    positions.set(docs[0].id, { x: 0.5, y: 0.5 });
    return positions;
  }
  const anchors = anchorsFor(groups.length);
  groups.forEach((members, clusterIndex) => {
    const count = members.length;
    const [ax, ay] = anchors[clusterIndex] || [0.5, 0.5];
    for (let index = 0; index < count; index += 1) {
      const docIndex = members[index];
      const angle = groups.length <= 1 ? -Math.PI / 2 + (index * 2 * Math.PI) / Math.max(1, count) : (index * 2 * Math.PI) / Math.max(1, count) - Math.PI / 2;
      const radius = count === 1 ? 0 : (groups.length <= 1 ? 0.2 : 0.085) * (0.75 + 0.35 * (index / Math.max(1, count - 1)));
      positions.set(docs[docIndex].id, {
        x: Math.min(0.9, Math.max(0.1, ax + radius * Math.cos(angle))),
        y: Math.min(0.9, Math.max(0.1, ay + radius * Math.sin(angle))),
      });
    }
  });

  const xs = docs.map((doc) => positions.get(doc.id)?.x ?? 0.5);
  const ys = docs.map((doc) => positions.get(doc.id)?.y ?? 0.5);
  const indexById = new Map(docs.map((doc, index) => [doc.id, index]));
  const edgeData = edges
    .map((edge) => ({ a: indexById.get(edge.from), b: indexById.get(edge.to), similarity: edge.similarity }))
    .filter((edge): edge is { a: number; b: number; similarity: number } => edge.a !== undefined && edge.b !== undefined);
  const anchorByDoc = docs.map((doc, index) => {
    const clusterIndex = assignments[index] || 0;
    return anchors[clusterIndex] || [0.5, 0.5];
  });

  for (let step = 0; step < 180; step += 1) {
    const fx = new Array<number>(n).fill(0);
    const fy = new Array<number>(n).fill(0);
    for (let i = 0; i < n; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        let dx = xs[i] - xs[j];
        let dy = ys[i] - ys[j];
        let d2 = dx * dx + dy * dy;
        if (d2 < 1e-8) {
          const angle = ((i + 1) * 12.9898 + (j + 1) * 78.233) % (Math.PI * 2);
          dx = Math.cos(angle) * 0.001;
          dy = Math.sin(angle) * 0.001;
          d2 = dx * dx + dy * dy;
        }
        const dist = Math.sqrt(d2);
        const repel = Math.min(0.012, 0.000035 / (d2 + 0.0015));
        fx[i] += (dx / dist) * repel;
        fy[i] += (dy / dist) * repel;
        fx[j] -= (dx / dist) * repel;
        fy[j] -= (dy / dist) * repel;
      }
    }
    for (const edge of edgeData) {
      let dx = xs[edge.b] - xs[edge.a];
      let dy = ys[edge.b] - ys[edge.a];
      let dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < 1e-6) {
        dx = 0.001;
        dy = 0.001;
        dist = Math.sqrt(dx * dx + dy * dy);
      }
      const target = groups.length <= 1 ? 0.24 : 0.2;
      const force = 0.05 * edge.similarity * (dist - target);
      fx[edge.a] += (dx / dist) * force;
      fy[edge.a] += (dy / dist) * force;
      fx[edge.b] -= (dx / dist) * force;
      fy[edge.b] -= (dy / dist) * force;
    }
    for (let i = 0; i < n; i += 1) {
      const [ax, ay] = anchorByDoc[i] || [0.5, 0.5];
      fx[i] += (ax - xs[i]) * 0.016;
      fy[i] += (ay - ys[i]) * 0.016;
      xs[i] = Math.min(0.93, Math.max(0.07, xs[i] + fx[i]));
      ys[i] = Math.min(0.93, Math.max(0.07, ys[i] + fy[i]));
    }
  }

  docs.forEach((doc, index) => {
    positions.set(doc.id, { x: round4(xs[index] as number), y: round4(ys[index] as number) });
  });
  return positions;
}

export function buildLibraryMap(records: BriefRecord[]): LibraryMap {
  const model = prepareModel(records);
  const docs = model.docs;
  const n = docs.length;
  if (!n) {
    return {
      method: METHOD_LEXICAL,
      stats: {
        briefs: 0,
        edges: 0,
        clusters: 0,
        isolated: 0,
        embeddings_ready: false,
        embeddings_vectors: 0,
        embeddings_total: 0,
      },
      nodes: [],
      edges: [],
      clusters: [],
      insights: [],
    };
  }

  let assignments: number[];
  let groups: number[][];
  let centers: Array<Map<string, number>>;
  if (model.semanticReady) {
    const clustered = clusterDocsBySimilarity(docs, model.similarity);
    assignments = clustered.assignments;
    groups = clustered.groups;
    centers = clusterCenters(docs, groups);
  } else {
    const clustered = clusterDocs(docs);
    assignments = clustered.assignments;
    groups = clustered.groups;
    centers = clustered.centers;
  }
  const infos = clusterInfo(docs, groups, centers);
  const clusters: MapCluster[] = groups.map((members, index) => ({
    id: index,
    label: infos[index]?.label || `тема ${index + 1}`,
    size: members.length,
    keywords: infos[index]?.keywords || [],
  }));

  const pairSim = (i: number, j: number): number => model.similarity[i][j] || 0;

  const edgeMap = new Map<string, MapEdge>();
  for (let i = 0; i < n; i += 1) {
    const neighbors = [];
    for (let j = 0; j < n; j += 1) {
      if (i === j) continue;
      const similarity = pairSim(i, j);
      if (similarity <= MIN_EDGE_SIMILARITY) continue;
      neighbors.push({ index: j, similarity });
    }
    neighbors.sort((a, b) => b.similarity - a.similarity || docs[a.index].id.localeCompare(docs[b.index].id));
    for (const neighbor of neighbors.slice(0, TOP_NEIGHBORS)) {
      const [left, right] = i < neighbor.index ? [i, neighbor.index] : [neighbor.index, i];
      const key = `${docs[left].id}|${docs[right].id}`;
      if (edgeMap.has(key)) continue;
      const similarity = neighbor.similarity;
      edgeMap.set(key, {
        from: docs[left].id,
        to: docs[right].id,
        similarity: round4(similarity),
        shared: sharedTerms(docs[left], docs[right]),
        same_cluster: assignments[left] === assignments[right],
      });
    }
  }
  const edges = [...edgeMap.values()].sort((a, b) => b.similarity - a.similarity || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));

  const degree = new Map<string, number>(docs.map((doc) => [doc.id, 0]));
  for (const edge of edges) {
    degree.set(edge.from, (degree.get(edge.from) || 0) + 1);
    degree.set(edge.to, (degree.get(edge.to) || 0) + 1);
  }

  const positions = layoutDocs(docs, assignments, groups, edges);
  const nodes: MapNode[] = docs.map((doc, index) => {
    const point = positions.get(doc.id) || { x: 0.5, y: 0.5 };
    return {
      id: doc.id,
      title: doc.record.title,
      summary: doc.record.summary,
      created_at: doc.record.created_at,
      updated_at: doc.record.updated_at,
      cluster: assignments[index] || 0,
      x: point.x,
      y: point.y,
      degree: degree.get(doc.id) || 0,
      keywords: doc.keywords,
    };
  }).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));

  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const clusterLabels = new Map(clusters.map((cluster) => [cluster.id, cluster.label]));
  const neighborClusters = new Map<string, Set<number>>(nodes.map((node) => [node.id, new Set<number>()]));
  for (const edge of edges) {
    const fromNode = nodeById.get(edge.from);
    const toNode = nodeById.get(edge.to);
    if (!fromNode || !toNode) continue;
    if (fromNode.cluster !== toNode.cluster) {
      neighborClusters.get(edge.from)?.add(toNode.cluster);
      neighborClusters.get(edge.to)?.add(fromNode.cluster);
    }
  }

  const bridgeCandidates = nodes
    .map((node) => ({
      node,
      clusters: [...(neighborClusters.get(node.id) || [])].sort((a, b) => a - b),
    }))
    .filter((item) => item.clusters.length >= 1 && (neighborClusters.get(item.node.id)?.size || 0) > 0 && clusters.length > 1)
    .map((item) => ({
      ...item,
      crossCount: [...edges].filter((edge) => (edge.from === item.node.id || edge.to === item.node.id)).filter((edge) => {
        const other = nodeById.get(edge.from === item.node.id ? edge.to : edge.from);
        return other && other.cluster !== item.node.cluster;
      }).length,
    }))
    .filter((item) => item.crossCount > 0)
    .sort((a, b) => b.crossCount - a.crossCount || b.node.degree - a.node.degree || a.node.id.localeCompare(b.node.id));

  const insights: MapInsight[] = [];
  const usedInsightNodes = new Set<string>();
  if (bridgeCandidates.length && clusters.length > 1) {
    const first = bridgeCandidates[0];
    const ownTopic = clusterLabels.get(first.node.cluster) || `тема ${first.node.cluster + 1}`;
    const neighborTopics = first.clusters.map((id) => clusterLabels.get(id) || `тема ${id + 1}`);
    const topics = [ownTopic, ...neighborTopics.filter((label) => label !== ownTopic)];
    const topicText = topics.length === 2
      ? `«${topics[0]}» и «${topics[1]}»`
      : `${topics.slice(0, -1).map((label) => `«${label}»`).join(", ")} и «${topics[topics.length - 1]}»`;
    insights.push({
      kind: "bridge",
      text: `Мост: «${first.node.title}» соединяет темы ${topicText}`,
      node_ids: [first.node.id],
    });
    usedInsightNodes.add(first.node.id);
  }
  if (edges.length) {
    const pairEdge = edges.find((edge) => {
      const a = nodeById.get(edge.from);
      const b = nodeById.get(edge.to);
      return Boolean(a && b && a.title.trim().toLowerCase() !== b.title.trim().toLowerCase());
    }) || edges[0];
    const fromNode = nodeById.get(pairEdge.from);
    const toNode = nodeById.get(pairEdge.to);
    if (fromNode && toNode) {
      const pct = Math.round(pairEdge.similarity * 100);
      insights.push({
        kind: "pair",
        text: `Сильная связь: «${fromNode.title}» ↔ «${toNode.title}» — ${pct}%`,
        node_ids: [fromNode.id, toNode.id],
      });
    }
  }
  if (insights.length < MAX_INSIGHTS) {
    const isolated = nodes.filter((node) => node.degree === 0).sort((a, b) => a.id.localeCompare(b.id))[0];
    if (isolated) {
      insights.push({
        kind: "isolated",
        text: `Отдельная тема: «${isolated.title}» — пока без сильных связей`,
        node_ids: [isolated.id],
      });
    } else {
      const secondBridge = bridgeCandidates.find((item) => !usedInsightNodes.has(item.node.id));
      if (secondBridge) {
        const topicA = clusterLabels.get(secondBridge.clusters[0]) || `тема ${secondBridge.clusters[0] + 1}`;
        insights.push({
          kind: "bridge",
          text: `Перекличка тем: «${secondBridge.node.title}» связан с темой «${topicA}»`,
          node_ids: [secondBridge.node.id],
        });
        usedInsightNodes.add(secondBridge.node.id);
      } else {
        const largest = [...clusters].sort((a, b) => b.size - a.size || a.id - b.id)[0];
        const member = nodes.find((node) => node.cluster === largest.id);
        if (largest && member) {
          insights.push({
            kind: "cluster",
            text: `Крупная тема «${largest.label}»: ${largest.size} ${largest.size === 1 ? "конспект" : largest.size >= 2 && largest.size <= 4 ? "конспекта" : "конспектов"}`,
            node_ids: [member.id],
          });
        }
      }
    }
  }

  return {
    method: model.semanticReady ? METHOD_HYBRID : METHOD_LEXICAL,
    stats: {
      briefs: nodes.length,
      edges: edges.length,
      clusters: clusters.length,
      isolated: nodes.filter((node) => node.degree === 0).length,
      embeddings_ready: model.semanticReady,
      embeddings_vectors: model.embeddingsVectors,
      embeddings_total: model.embeddingsTotal,
    },
    nodes,
    edges,
    clusters,
    insights: insights.slice(0, MAX_INSIGHTS),
  };
}

export function findLibraryPath(records: BriefRecord[], from: string, to: string): LibraryPath {
  const model = prepareModel(records);
  const docs = model.docs;
  const similarityMatrix = model.similarity;
  const indexById = new Map(docs.map((doc, index) => [doc.id, index]));
  if (!indexById.has(from) || !indexById.has(to)) {
    return {
      found: false,
      from,
      to,
      nodes: [],
      edges: [],
      steps: 0,
      code: "brief_not_found",
      message: "Конспект не найден.",
    };
  }
  if (from === to) {
    return { found: true, from, to, nodes: [from], edges: [], steps: 0 };
  }
  const start = indexById.get(from) as number;
  const target = indexById.get(to) as number;
  const n = docs.length;
  const dist = new Map<number, number>([[start, 0]]);
  const prev = new Map<number, number>();
  const visited = new Set<number>();
  while (visited.size < n) {
    let current = -1;
    let best = Infinity;
    for (const [index, value] of dist) {
      if (visited.has(index)) continue;
      if (value < best - 1e-12 || (Math.abs(value - best) <= 1e-12 && current >= 0 && docs[index].id.localeCompare(docs[current].id) < 0)) {
        best = value;
        current = index;
      }
    }
    if (current < 0) break;
    visited.add(current);
    for (let next = 0; next < n; next += 1) {
      if (next === current || visited.has(next)) continue;
      const similarity = similarityMatrix[current][next];
      if (similarity <= 0) continue;
      // Сильные связи резко дешевле слабых: маршрут выбирает цепочку
      // осмысленных общих тем, а не случайное слабое ребро.
      const cost = 1 / Math.max(0.0001, similarity * similarity) + 0.02;
      const candidate = best + cost;
      const known = dist.get(next);
      if (known === undefined || candidate < known - 1e-12) {
        dist.set(next, candidate);
        prev.set(next, current);
      }
    }
  }
  if (!dist.has(target) || (target !== start && !prev.has(target))) {
    return {
      found: false,
      from,
      to,
      nodes: [],
      edges: [],
      steps: 0,
      message: "Связи между конспектами не нашлось — попробуйте другую пару.",
    };
  }
  const pathIndexes: number[] = [target];
  while (pathIndexes[pathIndexes.length - 1] !== start) {
    const previous = prev.get(pathIndexes[pathIndexes.length - 1]);
    if (previous === undefined) {
      return {
        found: false,
        from,
        to,
        nodes: [],
        edges: [],
        steps: 0,
        message: "Связи между конспектами не нашлось — попробуйте другую пару.",
      };
    }
    pathIndexes.push(previous);
  }
  pathIndexes.reverse();
  const pathNodes = pathIndexes.map((index) => docs[index].id);
  const pathEdges: PathEdge[] = [];
  for (let index = 0; index < pathIndexes.length - 1; index += 1) {
    const a = pathIndexes[index];
    const b = pathIndexes[index + 1];
    const similarity = similarityMatrix[a][b];
    pathEdges.push({
      from: docs[a].id,
      to: docs[b].id,
      similarity: round4(similarity),
      shared: sharedTerms(docs[a], docs[b]),
    });
  }
  return {
    found: true,
    from,
    to,
    nodes: pathNodes,
    edges: pathEdges,
    steps: pathEdges.length,
  };
}
