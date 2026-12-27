#!/usr/bin/env node
import { parseArgs } from "node:util";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { ControllerMeta, RouteHandler } from "@antelopejs/interface-api";

import { LoadedCode } from "./loaded-code";
import { SourceCode } from "./source-code";
import { DocumentWriter } from "./document";

const USAGE = `antelope-openapi: write the OpenAPI 3.1 document of a built AntelopeJS module.

  --module <directory>   The module, by default the current directory
  --entry <file>         The built file that declares the routes, by default "main" of package.json
  --tsconfig <file>      Its TypeScript project, by default tsconfig.json
  --out <file>           The document, by default openapi.json in the module`;

interface Manifest {
  name: string;
  version: string;
  main?: string;
}

interface ApiInterface {
  ControllerMeta: typeof ControllerMeta;
  getRegisteredRouteHandlers(): Array<{ handler: RouteHandler }>;
}

function isManifest(value: unknown): value is Manifest {
  return (
    typeof value === "object" &&
    value !== null &&
    "name" in value &&
    typeof value.name === "string" &&
    "version" in value &&
    typeof value.version === "string" &&
    (!("main" in value) || typeof value.main === "string")
  );
}

function isApiInterface(value: unknown): value is ApiInterface {
  return (
    typeof value === "object" &&
    value !== null &&
    "ControllerMeta" in value &&
    typeof value.ControllerMeta === "function" &&
    "getRegisteredRouteHandlers" in value &&
    typeof value.getRegisteredRouteHandlers === "function"
  );
}

/** Whether the interface keeps what a parameter decorator says it reads. Without it, a body or a path parameter looks like any other read. */
function keepsSources(api: ApiInterface): boolean {
  const meta = new api.ControllerMeta(class {});
  const source = { in: "query", name: "probe" } as const;
  meta.setProvider("probe", undefined, () => undefined, source);
  return meta.computed_props.probe.source !== undefined;
}

function readManifest(directory: string): Manifest {
  const path = join(directory, "package.json");
  const manifest: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isManifest(manifest)) {
    throw new Error(`${path} needs a name and a version`);
  }
  return manifest;
}

function generate(): void {
  const { values } = parseArgs({
    options: {
      module: { type: "string", default: "." },
      entry: { type: "string" },
      tsconfig: { type: "string", default: "tsconfig.json" },
      out: { type: "string" },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const directory = resolve(values.module);
  const { name, version, main } = readManifest(directory);
  const entry = values.entry ?? main;
  if (entry === undefined) {
    throw new Error(`${directory} needs a main file, or --entry`);
  }
  const load = createRequire(join(directory, "package.json"));
  const loaded = new LoadedCode(load.cache);
  load(resolve(directory, entry));
  const api: unknown = load("@antelopejs/interface-api");
  if (!isApiInterface(api)) {
    throw new Error(`${directory} loads no @antelopejs/interface-api`);
  }
  if (!keepsSources(api)) {
    throw new Error(
      `${directory} needs @antelopejs/interface-api 0.4.2 or later`,
    );
  }
  const document = new DocumentWriter(
    api.getRegisteredRouteHandlers().map(({ handler }) => handler),
    loaded,
    new SourceCode(resolve(directory, values.tsconfig), loaded.files),
  ).write({ title: name, version });
  loaded.close();

  const out = resolve(values.out ?? join(directory, "openapi.json"));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(document, undefined, 2)}\n`);
  const operations = Object.values(document.paths).flatMap((path) =>
    Object.values(path),
  );
  console.log(
    `${out}: ${operations.length} operations, ${document["x-undescribed"].length} notes in x-undescribed`,
  );
}

generate();
process.exit();
