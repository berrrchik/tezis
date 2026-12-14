#!/usr/bin/env node
/**
 * Генерирует Swift-модели из packages/contracts/contract.json.
 * Идемпотентно: файл перезаписывается только при изменении.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const contract = JSON.parse(
  await readFile(resolve(root, "packages/contracts/contract.json"), "utf8"),
);

const swiftType = (type) => {
  if (type === "string") return "String";
  if (type === "boolean") return "Bool";
  if (type === "number") return "Double";
  if (type === "string[]") return "[String]";
  throw new Error(`Неизвестный тип: ${type}`);
};

const blocks = Object.entries(contract.types).map(([name, fields]) => {
  const lines = Object.entries(fields).map(
    ([field, type]) => `    public let ${field}: ${swiftType(type)}`,
  );
  return `public struct ${name}: Codable {\n${lines.join("\n")}\n}`;
});

const output = `// Сгенерировано из packages/contracts/contract.json. Не править руками.\n` +
  `import Foundation\n\n${blocks.join("\n\n")}\n`;

const target = resolve(root, "apps/mobile/Tezis/Contracts.swift");
await mkdir(dirname(target), { recursive: true });
const previous = await readFile(target, "utf8").catch(() => "");
if (previous !== output) {
  await writeFile(target, output, "utf8");
  console.log("Contracts.swift обновлён");
} else {
  console.log("Contracts.swift без изменений");
}

const jsonTarget = resolve(root, "apps/web/public/contract.json");
await mkdir(dirname(jsonTarget), { recursive: true });
const json = JSON.stringify(contract, null, 2) + "\n";
const prevJson = await readFile(jsonTarget, "utf8").catch(() => "");
if (prevJson !== json) {
  await writeFile(jsonTarget, json, "utf8");
  console.log("contract.json обновлён");
}
