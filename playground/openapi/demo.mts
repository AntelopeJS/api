import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { Validator } from "@seriousme/openapi-schema-validator";

import { type Document, fillTypes } from "./types.mts";

const BASE_URL = "http://127.0.0.1:5010";
const START_ATTEMPTS = 60;

const TSC_OPTIONS =
  "--strict --skipLibCheck --esModuleInterop --types node --target esnext --module commonjs";

const playground = join(import.meta.dirname, "..");
const output = join(playground, "dist", "openapi");
const documentPath = join(output, "openapi.json");
const clientPath = join(output, "client");
const compiled = join(output, "compiled");

/** The document as the server sends it, or undefined when nothing serves one yet. */
async function fetchDocument(): Promise<string | undefined> {
  const response = await fetch(`${BASE_URL}/openapi.json`).catch(
    () => undefined,
  );
  return response?.ok ? response.text() : undefined;
}

async function startedDocument(): Promise<string> {
  for (let attempt = 0; attempt < START_ATTEMPTS; attempt += 1) {
    const document = await fetchDocument();
    if (document) {
      return document;
    }
    await wait(1000);
  }
  throw new Error(`No document at ${BASE_URL}/openapi.json`);
}

/** Whether a value `validate` accepted has paths, which OpenAPI makes optional. */
function hasPaths(value: unknown): value is Document {
  return (
    typeof value === "object" &&
    value !== null &&
    "paths" in value &&
    typeof value.paths === "object" &&
    value.paths !== null &&
    "components" in value &&
    typeof value.components === "object" &&
    value.components !== null
  );
}

/** Writes the document, prints what the validator says of the file, and refuses an invalid one. */
async function validate(document: string, path: string): Promise<void> {
  mkdirSync(output, { recursive: true });
  writeFileSync(path, document);
  const validator = new Validator();
  const { valid, errors } = await validator.validate(path);
  console.log(path, { valid, version: validator.version, errors });
  if (!valid) {
    throw new Error("The document is not valid");
  }
}

function step(title: string): void {
  console.log(`\n== ${title}`);
}

function run(command: string, args: string[]): void {
  const { status } = spawnSync(command, args, {
    cwd: playground,
    stdio: "inherit",
  });
  if (status !== 0) {
    throw new Error(`${command} ${args[0]} exited with ${status}`);
  }
}

async function demo(): Promise<void> {
  step("1. The document @antelopejs/api serves, from the decorators");
  const served = await startedDocument();
  await validate(served, join(output, "served.json"));
  const document: unknown = JSON.parse(served);
  if (!hasPaths(document)) {
    throw new Error("The document has no paths");
  }

  step("2. Body and answer types, read from the TypeScript source");
  console.log(fillTypes(document, join(playground, "tsconfig.json")));

  step("3. @seriousme/openapi-schema-validator on the typed document");
  await validate(JSON.stringify(document, undefined, 2), documentPath);

  step("4. @hey-api/openapi-ts generates the client, tsc checks the calls");
  run("pnpm", ["exec", "openapi-ts", "-i", documentPath, "-o", clientPath]);
  copyFileSync(
    join(import.meta.dirname, "calls.ts.template"),
    join(output, "calls.ts"),
  );
  run("pnpm", [
    "exec",
    "tsc",
    ...TSC_OPTIONS.split(" "),
    "--outDir",
    compiled,
    join(output, "calls.ts"),
  ]);
  console.log("tsc: no error");

  step("5. The client calls the server");
  run(process.execPath, [join(compiled, "calls.js"), BASE_URL]);
}

let server: ChildProcess | undefined;
if (!(await fetchDocument())) {
  server = spawn(
    "pnpm",
    ["exec", "ajs", "project", "run", "-p", "playground"],
    {
      cwd: join(playground, ".."),
      stdio: "ignore",
      detached: true,
    },
  );
}
try {
  await demo();
} finally {
  if (server?.pid) {
    process.kill(-server.pid);
  }
}
