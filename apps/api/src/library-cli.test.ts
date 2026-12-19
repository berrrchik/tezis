import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("./library-cli.js", import.meta.url));
const SAMPLE = [
  {
    id: "br_first01",
    title: "Первый конспект",
    summary: "Короткое резюме первого конспекта.",
    bullets: ["Тезис один", "Тезис два", "Тезис три"],
    actions: ["Действие один", "Действие два", "Действие три"],
    created_at: "2026-12-18T10:00:00.000Z",
    updated_at: "2026-12-18T10:00:00.000Z",
    vector: [0.1, 0.2, 0.3],
  },
  {
    id: "br_second2",
    title: "Второй конспект",
    summary: "Короткое резюме второго конспекта.",
    bullets: ["Тезис A", "Тезис B", "Тезис C"],
    actions: ["Шаг A", "Шаг B", "Шаг C"],
    created_at: "2026-12-18T11:00:00.000Z",
    updated_at: "2026-12-18T11:00:00.000Z",
    vector: [],
  },
];

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "tezis-library-cli-"));
  await writeFile(join(dir, "library.json"), JSON.stringify({ briefs: SAMPLE }, null, 2), "utf8");
  return dir;
}

function run(dir: string, args: string[], input?: string) {
  return spawnSync(process.execPath, [CLI, ...args], {
    env: { ...process.env, DATA_DIR: dir, MOCK_AI: "1", OPENAI_API_KEY: "" },
    input: input ?? "",
    encoding: "utf8",
  });
}

async function libraryIds(dir: string): Promise<string[]> {
  const data = JSON.parse(await readFile(join(dir, "library.json"), "utf8")) as { briefs: Array<{ id: string }> };
  return data.briefs.map((item) => item.id);
}

test("library CLI exports to stdout/file and archives the library", async () => {
  const dir = await fixture();
  try {
    const stdout = run(dir, ["export", "-"]);
    assert.equal(stdout.status, 0, stdout.stderr);
    const parsed = JSON.parse(stdout.stdout) as { format: string; version: number; count: number; briefs: Array<{ id: string }> };
    assert.equal(parsed.format, "tezis-library");
    assert.equal(parsed.version, 1);
    assert.equal(parsed.count, 2);
    assert.deepEqual(parsed.briefs.map((item) => item.id), ["br_first01", "br_second2"]);
    assert.match(stdout.stdout, /0\.1/);

    const out = join(dir, "export.json");
    const first = run(dir, ["export", out]);
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /Экспортировано 2 конспекта/);
    const second = run(dir, ["export", out]);
    assert.notEqual(second.status, 0);
    assert.match(second.stderr, /уже существует/);
    const forced = run(dir, ["export", out, "--force"]);
    assert.equal(forced.status, 0, forced.stderr);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("library CLI reset needs confirmation, backs up and clears cache and library", async () => {
  const dir = await fixture();
  try {
    await writeFile(join(dir, "cache.json"), JSON.stringify({ old: { at: 1 } }), "utf8");
    const blocked = run(dir, ["reset"]);
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /Нужно подтверждение/);
    assert.deepEqual(await libraryIds(dir), ["br_first01", "br_second2"]);

    const reset = run(dir, ["reset", "--yes"]);
    assert.equal(reset.status, 0, reset.stderr);
    assert.match(reset.stdout, /Удалено 2 конспекта/);
    assert.deepEqual(await libraryIds(dir), []);
    assert.equal(await readFile(join(dir, "cache.json"), "utf8"), "{}\n");
    const backups = await readdir(join(dir, "backups"));
    assert.equal(backups.length, 1);
    const backup = JSON.parse(await readFile(join(dir, "backups", backups[0]), "utf8")) as { count: number; briefs: Array<{ id: string }> };
    assert.equal(backup.count, 2);
    assert.equal(backup.briefs[0].id, "br_first01");

    const restore = run(dir, ["import", join(dir, "backups", backups[0]), "--yes"]);
    assert.equal(restore.status, 0, restore.stderr);
    assert.match(restore.stdout, /Импортировано 2 конспекта/);
    assert.deepEqual(await libraryIds(dir), ["br_first01", "br_second2"]);
    const restored = JSON.parse(await readFile(join(dir, "library.json"), "utf8")) as { briefs: Array<{ vector: number[] }> };
    assert.deepEqual(restored.briefs[0].vector, [0.1, 0.2, 0.3]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("library CLI import validates files, requires confirmation for non-empty library and backs up", async () => {
  const dir = await fixture();
  try {
    const brokenFile = join(dir, "broken.json");
    await writeFile(brokenFile, "{not json", "utf8");
    const broken = run(dir, ["import", brokenFile, "--yes"]);
    assert.notEqual(broken.status, 0);
    assert.match(broken.stderr, /не является корректным JSON/);
    assert.deepEqual(await libraryIds(dir), ["br_first01", "br_second2"]);

    const emptyExport = JSON.stringify({ format: "tezis-library", version: 1, briefs: [] });
    await writeFile(join(dir, "cache.json"), JSON.stringify({ old: true }), "utf8");
    const blocked = run(dir, ["import", "-"], emptyExport);
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /Нужно подтверждение/);
    assert.deepEqual(await libraryIds(dir), ["br_first01", "br_second2"]);

    const replace = run(dir, ["import", "-", "--yes"], emptyExport);
    assert.equal(replace.status, 0, replace.stderr);
    assert.match(replace.stdout, /Импортировано 0 конспектов \(было 2\)/);
    assert.match(replace.stdout, /Бэкап прежней библиотеки/);
    assert.deepEqual(await libraryIds(dir), []);
    assert.equal(await readFile(join(dir, "cache.json"), "utf8"), "{}\n");
    const backups = await readdir(join(dir, "backups"));
    assert.equal(backups.length, 1);

    const duplicateIds = JSON.stringify({
      format: "tezis-library",
      version: 1,
      briefs: [SAMPLE[0], { ...SAMPLE[1], id: SAMPLE[0].id }],
    });
    const duplicated = run(dir, ["import", "-", "--yes"], duplicateIds);
    assert.notEqual(duplicated.status, 0);
    assert.match(duplicated.stderr, /Повторяющийся id/);
    assert.deepEqual(await libraryIds(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
