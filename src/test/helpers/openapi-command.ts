import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";

import type { OpenApiDocument } from "../../openapi/open-api";

const ROOT = join(__dirname, "..", "..", "..");

function isTable(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

function isOpenApiDocument(value: unknown): value is OpenApiDocument {
  return (
    isTable(value) &&
    "openapi" in value &&
    value.openapi === "3.1.1" &&
    "paths" in value &&
    isTable(value.paths) &&
    "components" in value &&
    isTable(value.components) &&
    "x-undescribed" in value &&
    Array.isArray(value["x-undescribed"])
  );
}

/** Runs the command a module author runs, on one built file of `src/test`. */
export function openApiOf(entry: string, module = ROOT): OpenApiDocument {
  const directory = mkdtempSync(join(tmpdir(), "openapi-"));
  const out = join(directory, "openapi.json");
  try {
    execFileSync(process.execPath, [
      join(ROOT, "dist", "openapi", "cli.js"),
      `--module=${module}`,
      `--entry=${join(ROOT, "dist", "test", entry)}`,
      `--tsconfig=${join(module, "tsconfig.json")}`,
      `--out=${out}`,
    ]);
    const document: unknown = JSON.parse(readFileSync(out, "utf8"));
    if (!isOpenApiDocument(document)) {
      throw new Error(`${out} holds no OpenAPI document`);
    }
    return document;
  } finally {
    rmSync(directory, { recursive: true });
  }
}
