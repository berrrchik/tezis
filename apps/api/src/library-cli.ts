#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  clearAllBriefs,
  getAllBriefs,
  replaceAllBriefs,
  type BriefRecord,
} from "./library.js";

const FORMAT = "tezis-library";
const VERSION = 1;
const MAX_IMPORT_BYTES = 64 * 1024 * 1024;
const DATA_DIR = resolve(process.env.DATA_DIR || "./data");
const BACKUP_DIR = join(DATA_DIR, "backups");
const BRIEF_CACHE = join(DATA_DIR, "cache.json");

type ExportPackage = {
  format: typeof FORMAT;
  version: typeof VERSION;
  exported_at: string;
  count: number;
  briefs: BriefRecord[];
};

function countLabel(count: number, one: string, few: string, many: string): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  const word = mod10 === 1 && mod100 !== 11 ? one : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? few : many;
  return `${count} ${word}`;
}

class CliError extends Error {}

function usage(): string {
  return [
    "Тезис · библиотека конспектов",
    "",
    "Команды:",
    "  export [файл] [--force]",
    "      Сохранить все конспекты в JSON. «-» — вывести JSON в stdout.",
    "      По умолчанию: tezis-library-<дата>.json в текущей папке.",
    "  import <файл> [--yes]",
    "      Загрузить конспекты из JSON; «-» — читать stdin.",
    "      Непустая библиотека заменяется только после подтверждения или --yes.",
    "      Перед заменой создаётся бэкап в DATA_DIR/backups/.",
    "  reset [--yes]",
    "      Удалить все конспекты. Нужно подтверждение или --yes.",
    "      Перед удалением создаётся бэкап; кэш /api/brief очищается.",
    "",
    "Данные: DATA_DIR (по умолчанию ./data).",
  ].join("\n");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseFlags(args: string[], allowed: string[]): { flags: Set<string>; positional: string[] } {
  const flags = new Set<string>();
  const positional: string[] = [];
  for (const arg of args) {
    if (arg.startsWith("--")) {
      if (!allowed.includes(arg)) throw new CliError(`Неизвестный параметр: ${arg}`);
      flags.add(arg);
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

function requireString(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string") throw new CliError(`${label}: ожидается строка.`);
  const clean = value.trim();
  if (!clean) throw new CliError(`${label}: строка не должна быть пустой.`);
  if (clean.length > maxLength) throw new CliError(`${label}: длиннее ${maxLength} символов.`);
  return clean;
}

function stringList(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new CliError(`${label}: ожидается массив строк.`);
  if (value.length > 50) throw new CliError(`${label}: слишком много элементов (максимум 50).`);
  return value.map((item, index) => requireString(item, `${label}[${index}]`, 2000));
}

function isoDate(value: unknown, fallback: string): string {
  if (typeof value !== "string" || !value.trim()) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return fallback;
  return date.toISOString();
}

function parseRecord(raw: unknown, index: number, now: string): BriefRecord {
  const label = `Конспект №${index + 1}`;
  if (!isObject(raw)) throw new CliError(`${label}: ожидается объект.`);
  const id = requireString(raw.id, `${label}.id`, 80);
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new CliError(`${label}.id: недопустимые символы.`);
  const title = requireString(raw.title, `${label}.title`, 500);
  const summary = requireString(raw.summary, `${label}.summary`, 5000);
  const bullets = stringList(raw.bullets, `${label}.bullets`);
  const actions = stringList(raw.actions, `${label}.actions`);
  let vector: number[] = [];
  if (raw.vector !== undefined) {
    if (!Array.isArray(raw.vector) || raw.vector.length > 20_000 || !raw.vector.every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw new CliError(`${label}.vector: ожидается массив конечных чисел.`);
    }
    vector = raw.vector as number[];
  }
  let sourceHash: string | undefined;
  if (raw.source_hash !== undefined) {
    if (typeof raw.source_hash !== "string" || raw.source_hash.length > 200) {
      throw new CliError(`${label}.source_hash: ожидается строка до 200 символов.`);
    }
    sourceHash = raw.source_hash;
  }
  return {
    id,
    title,
    summary,
    bullets,
    actions,
    ...(sourceHash !== undefined ? { source_hash: sourceHash } : {}),
    created_at: isoDate(raw.created_at, now),
    updated_at: isoDate(raw.updated_at, now),
    vector,
  };
}

function parseImport(text: string): BriefRecord[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new CliError(`Файл не является корректным JSON: ${error instanceof Error ? error.message : "ошибка разбора"}`);
  }
  if (!isObject(parsed) || !Array.isArray(parsed.briefs)) {
    throw new CliError("Ожидается экспорт «Тезиса» с полем briefs.");
  }
  if (parsed.format !== undefined && parsed.format !== FORMAT) {
    throw new CliError(`Неизвестный формат экспорта: ${String(parsed.format)}`);
  }
  if (parsed.version !== undefined && parsed.version !== VERSION) {
    throw new CliError(`Неподдерживаемая версия экспорта: ${String(parsed.version)}`);
  }
  const now = new Date().toISOString();
  const briefs = parsed.briefs.map((item, index) => parseRecord(item, index, now));
  const ids = new Set<string>();
  for (const brief of briefs) {
    if (ids.has(brief.id)) throw new CliError(`Повторяющийся id конспекта: ${brief.id}`);
    ids.add(brief.id);
  }
  return briefs;
}

function buildPackage(briefs: BriefRecord[]): ExportPackage {
  return {
    format: FORMAT,
    version: VERSION,
    exported_at: new Date().toISOString(),
    count: briefs.length,
    briefs,
  };
}

async function pathExists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

async function writeAtomic(file: string, content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, content, "utf8");
  await rename(tmp, file);
}

async function createBackup(briefs: BriefRecord[]): Promise<string> {
  await mkdir(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  let target = join(BACKUP_DIR, `library-backup-${stamp}.json`);
  let suffix = 2;
  while (await pathExists(target)) {
    target = join(BACKUP_DIR, `library-backup-${stamp}-${suffix}.json`);
    suffix += 1;
  }
  await writeAtomic(target, `${JSON.stringify(buildPackage(briefs), null, 2)}\n`);
  return target;
}

async function clearBriefCache(): Promise<void> {
  await writeAtomic(BRIEF_CACHE, "{}\n");
}

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_IMPORT_BYTES) throw new CliError("Входной поток больше 64 МБ.");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readImportSource(file: string): Promise<string> {
  if (file === "-") return readStdinText();
  const info = await stat(file);
  if (!info.isFile()) throw new CliError(`Не файл: ${file}`);
  if (info.size > MAX_IMPORT_BYTES) throw new CliError("Файл импорта больше 64 МБ.");
  return readFile(file, "utf8");
}

async function askConfirmation(question: string): Promise<string | null> {
  if (!process.stdin.isTTY) return null;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

async function commandExport(args: string[]): Promise<void> {
  const { flags, positional } = parseFlags(args, ["--force"]);
  if (positional.length > 1) throw new CliError("export принимает максимум один путь к файлу.");
  const briefs = await getAllBriefs();
  const text = `${JSON.stringify(buildPackage(briefs), null, 2)}\n`;
  if (positional[0] === "-") {
    process.stdout.write(text);
    return;
  }
  const target = resolve(positional[0] || `tezis-library-${new Date().toISOString().slice(0, 10)}.json`);
  if (await pathExists(target) && !flags.has("--force")) {
    throw new CliError(`Файл уже существует: ${target}. Добавьте --force, чтобы перезаписать.`);
  }
  await writeAtomic(target, text);
  console.log(`Экспортировано ${countLabel(briefs.length, "конспект", "конспекта", "конспектов")} → ${target}`);
}

async function commandImport(args: string[]): Promise<void> {
  const { flags, positional } = parseFlags(args, ["--yes"]);
  if (positional.length !== 1) throw new CliError("import принимает путь к файлу (или «-» для stdin).");
  const incoming = parseImport(await readImportSource(positional[0]));
  const current = await getAllBriefs();
  if (current.length > 0 && !flags.has("--yes")) {
    const answer = await askConfirmation(
      `В библиотеке уже ${countLabel(current.length, "конспект", "конспекта", "конспектов")}. Заменить на ${countLabel(incoming.length, "конспект", "конспекта", "конспектов")} из файла? Введите «да» для продолжения: `,
    );
    if (answer === null) {
      throw new CliError("Нужно подтверждение: запустите в терминале или добавьте --yes.");
    }
    if (!["да", "yes", "y", "д"].includes(answer.toLowerCase())) {
      console.log("Импорт отменён, библиотека не изменена.");
      return;
    }
  }
  const backup = current.length > 0 ? await createBackup(current) : null;
  await replaceAllBriefs(incoming);
  if (incoming.length === 0) await clearBriefCache();
  console.log(`Импортировано ${countLabel(incoming.length, "конспект", "конспекта", "конспектов")} (было ${current.length}).`);
  if (backup) console.log(`Бэкап прежней библиотеки: ${backup}`);
  if (incoming.length === 0) console.log("Кэш /api/brief очищен.");
}

async function commandReset(args: string[]): Promise<void> {
  const { flags, positional } = parseFlags(args, ["--yes"]);
  if (positional.length > 0) throw new CliError("reset не принимает аргументов, кроме --yes.");
  const current = await getAllBriefs();
  if (current.length === 0) {
    await clearBriefCache();
    console.log("Библиотека уже пуста; кэш /api/brief очищен.");
    return;
  }
  if (!flags.has("--yes")) {
    const answer = await askConfirmation(
      `Удалить все конспекты (${current.length})? Введите «удалить» для подтверждения: `,
    );
    if (answer === null) {
      throw new CliError("Нужно подтверждение: запустите в терминале или добавьте --yes.");
    }
    if (!["удалить", "reset"].includes(answer.toLowerCase())) {
      console.log("Сброс отменён, библиотека не изменена.");
      return;
    }
  }
  const backup = await createBackup(current);
  await clearAllBriefs();
  await clearBriefCache();
  console.log(`Удалено ${countLabel(current.length, "конспект", "конспекта", "конспектов")}.`);
  console.log(`Бэкап: ${backup}`);
  console.log("Кэш /api/brief очищен.");
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help" || command === "-h" || command === "help") {
    console.log(usage());
    return;
  }
  if (command === "export") await commandExport(args);
  else if (command === "import") await commandImport(args);
  else if (command === "reset") await commandReset(args);
  else throw new CliError(`Неизвестная команда: ${command}\n\n${usage()}`);
}

main().catch((error) => {
  console.error(`Ошибка: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
