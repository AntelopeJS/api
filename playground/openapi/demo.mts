import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { Validator } from "@seriousme/openapi-schema-validator";

const BASE_URL = "http://127.0.0.1:5010";
const START_ATTEMPTS = 60;

const TSC_OPTIONS =
  "--strict --skipLibCheck --esModuleInterop --types node --target esnext --module commonjs";

const playground = join(import.meta.dirname, "..");
const root = join(playground, "..");
const output = join(playground, "dist", "openapi");
const documentPath = join(output, "openapi.json");
const clientPath = join(output, "client");
const compiled = join(output, "compiled");

function step(title: string): void {
  console.log(`\n== ${title}`);
}

function run(command: string, args: string[], directory = playground): void {
  const { status } = spawnSync(command, args, {
    cwd: directory,
    stdio: "inherit",
  });
  if (status !== 0) {
    throw new Error(`${command} ${args[0]} exited with ${status}`);
  }
}

/** Prints what the validator says of the document, and refuses an invalid one. */
async function validate(path: string): Promise<void> {
  const validator = new Validator();
  const { valid, errors } = await validator.validate(path);
  console.log({ valid, version: validator.version, errors });
  if (!valid) {
    throw new Error("The document is not valid");
  }
}

async function isServed(): Promise<boolean> {
  const response = await fetch(`${BASE_URL}/library/books`).catch(
    () => undefined,
  );
  return response?.ok === true;
}

async function untilServed(): Promise<void> {
  for (let attempt = 0; attempt < START_ATTEMPTS; attempt += 1) {
    if (await isServed()) {
      return;
    }
    await wait(1000);
  }
  throw new Error(`Nothing serves the library at ${BASE_URL}`);
}

function startServer(): ChildProcess {
  return spawn("pnpm", ["exec", "ajs", "project", "run", "-p", "playground"], {
    cwd: root,
    stdio: "ignore",
    detached: true,
  });
}

async function callServer(): Promise<void> {
  const server = (await isServed()) ? undefined : startServer();
  try {
    await untilServed();
    run(process.execPath, [join(compiled, "calls.js"), BASE_URL]);
  } finally {
    if (server?.pid) {
      process.kill(-server.pid);
    }
  }
}

step("1. The build writes the document, and no server runs");
run("pnpm", ["exec", "tsc"], root);
run("pnpm", ["exec", "tsc"]);
run(process.execPath, [
  join(root, "dist", "openapi", "cli.js"),
  `--out=${documentPath}`,
]);

step("2. @seriousme/openapi-schema-validator checks it");
await validate(documentPath);

step("3. @hey-api/openapi-ts generates the client, tsc checks the calls");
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

step("4. The client calls the server");
await callServer();
