import type ts from "typescript";
import type { RouteHandler } from "@antelopejs/interface-api";

import { Tracer } from "./trace";
import { Evaluator } from "./evaluator";
import type { Facts } from "./facts";
import { AnswerWriter } from "./answers";
import { BodyWriter } from "./body-writer";
import type { Schema } from "./json-schema";
import type { LoadedCode } from "./loaded-code";
import { parametersOf, type SourceCode } from "./source-code";
import { type ReadRoute, RouteReader } from "./route-reader";
import { isVacuous, membersOf, NOTHING, SchemaWriter } from "./schema-writer";
import {
  JSON_TYPE,
  METHODS,
  type OpenApiDocument,
  type OpenApiInfo,
  type OpenApiParameter,
  type Operation,
  SECURITY_SCHEMES,
  STRING,
  type Undescribed,
} from "./open-api";

const AUTHORIZATION = "authorization";

const UNAUTHORIZED = 401;

const STRINGS: Schema = { type: "array", items: STRING };

/** A parameter of a location, delimited as `compileDynamicRoute` delimits it. */
const LOCATION_PARAMETER = /:([a-zA-Z0-9]+)/g;

const PATH_PARAMETER = /\{([a-zA-Z0-9]+)\}/g;

/** Whether the parameter is the credential of the request, which OpenAPI keeps out of the parameters. */
function isCredential({ in: place, name }: OpenApiParameter): boolean {
  return place === "header" && name === AUTHORIZATION;
}

function handlerName({ controller, callback }: RouteHandler): string {
  return `${controller.name || "Controller"}.${callback.name || "anonymous"}`;
}

/** The location as the server matches it: one slash before each segment, and none after the last. */
function pathOf(location: string): string {
  return `/${location
    .split("/")
    .filter((part) => part)
    .join("/")}`;
}

/** Why no OpenAPI path can stand for the location, or undefined when one can. */
function undescribableLocation(location: string): string | undefined {
  if (location.includes("::")) {
    return "catch-all segment: an OpenAPI path parameter cannot hold a slash";
  }
  const names = Array.from(
    location.matchAll(LOCATION_PARAMETER),
    ([, name]) => name,
  );
  return new Set(names).size === names.length
    ? undefined
    : "the location names a parameter twice";
}

/** Describes the routes of one module, from its registered handlers and its source. */
export class DocumentWriter {
  private readonly paths: OpenApiDocument["paths"] = {};
  private readonly undescribed: Undescribed[] = [];
  private readonly schemes = new Set<keyof typeof SECURITY_SCHEMES>();
  private readonly pathsByTemplate = new Map<string, string>();
  private readonly nameCounts = new Map<string, number>();
  private readonly handlers: RouteHandler[];
  private readonly checker: ts.TypeChecker;
  private readonly reader: RouteReader;
  private readonly schemas: SchemaWriter;
  private readonly bodies: BodyWriter;
  private readonly answers: AnswerWriter;

  constructor(handlers: RouteHandler[], loaded: LoadedCode, code: SourceCode) {
    const evaluator = new Evaluator(code, loaded);
    this.handlers = handlers;
    this.checker = code.checker;
    this.reader = new RouteReader(
      handlers,
      evaluator,
      new Tracer(code, evaluator),
    );
    this.schemas = new SchemaWriter(code.checker);
    this.bodies = new BodyWriter(this.schemas, code.checker);
    this.answers = new AnswerWriter(this.schemas, code.checker);
  }

  /**
   * The routes as an OpenAPI 3.1 document. `x-undescribed` lists what the
   * document leaves out, and why.
   */
  write({ title, version }: OpenApiInfo): OpenApiDocument {
    for (const handler of this.handlers) {
      if (handler.mode === "handler") {
        this.addRoute(handler);
      } else if (handler.mode === "websocket") {
        this.leaveOut(handler, "websocket route");
      }
    }
    return {
      openapi: "3.1.1",
      info: { title, version },
      paths: this.paths,
      components: {
        schemas: this.schemas.schemas,
        securitySchemes: Object.fromEntries(
          Object.entries(SECURITY_SCHEMES).filter(([name]) =>
            [...this.schemes].some((scheme) => scheme === name),
          ),
        ),
      },
      "x-undescribed": this.undescribed,
    };
  }

  private leaveOut(handler: RouteHandler, reason: string): void {
    const { location } = handler;
    this.undescribed.push({ handler: handlerName(handler), location, reason });
  }

  private addRoute(handler: RouteHandler): void {
    const { location } = handler;
    const method = METHODS.find(
      (known) => known === handler.method.toLowerCase(),
    );
    if (!method) {
      this.leaveOut(handler, `"${handler.method}" is not an OpenAPI method`);
      return;
    }
    const reason = undescribableLocation(location);
    if (reason) {
      this.leaveOut(handler, reason);
      return;
    }
    const matched = pathOf(location);
    const template = matched.replace(LOCATION_PARAMETER, "{}");
    const path =
      this.pathsByTemplate.get(template) ??
      matched.replace(LOCATION_PARAMETER, "{$1}");
    this.pathsByTemplate.set(template, path);
    this.paths[path] ??= {};
    this.paths[path][method] ??= this.describe(handler, path);
  }

  private operationId(handler: RouteHandler): string {
    const name = handlerName(handler);
    const count = (this.nameCounts.get(name) ?? 0) + 1;
    this.nameCounts.set(name, count);
    return count === 1 ? name : `${name}.${count}`;
  }

  private describe(handler: RouteHandler, path: string): Operation {
    const route = this.reader.read(handler);
    const { answers, isKnown } = this.answers.write(route);
    if (!isKnown) {
      this.leaveOut(handler, "answer: its type is unknown");
    }
    route.unread.forEach((reason) => this.leaveOut(handler, reason));
    const reads = this.describeReads(route);
    return {
      operationId: this.operationId(handler),
      tags: [handler.controller.name || "Controller"],
      parameters: [
        ...Array.from(
          path.matchAll(PATH_PARAMETER),
          ([, name]): OpenApiParameter => ({
            name,
            in: "path",
            required: true,
            schema: STRING,
          }),
        ),
        ...reads.filter((read) => !isCredential(read)),
      ],
      requestBody: this.describeBody(route),
      security: reads.some(isCredential)
        ? this.describeSecurity(route.facts)
        : undefined,
      responses: answers,
    };
  }

  private describeReads({ facts, sources }: ReadRoute): OpenApiParameter[] {
    const found = new Map<string, OpenApiParameter>();
    for (const read of [...sources, ...facts.reads.values()]) {
      if (read.in !== "query" && read.in !== "header") {
        continue;
      }
      const name = read.in === "header" ? read.name.toLowerCase() : read.name;
      const key = `${read.in} ${name}`;
      if (!found.has(key) || read.multiple) {
        found.set(key, {
          name,
          in: read.in,
          required: false,
          schema: read.multiple ? STRINGS : STRING,
        });
      }
    }
    return [...found.values()];
  }

  /** A route needs the credential when its code can answer 401. */
  private describeSecurity(facts: Facts): Operation["security"] {
    const scheme = facts.readsBearer ? "bearer" : AUTHORIZATION;
    this.schemes.add(scheme);
    const isNeeded = [...facts.answers.values()].some(
      ({ status }) => status === UNAUTHORIZED,
    );
    return [{ [scheme]: [] }, ...(isNeeded ? [] : [{}])];
  }

  private describeBody(route: ReadRoute): Operation["requestBody"] {
    const source = route.sources.find(({ in: place }) => place === "body");
    if (source?.in !== "body") {
      return undefined;
    }
    const { contentType } = source;
    const declared = this.declaredBody(route);
    if (declared) {
      return {
        required: !membersOf(declared).some(({ flags }) => flags & NOTHING),
        content: { [contentType]: { schema: this.schemas.write(declared) } },
      };
    }
    const read = this.bodies.write(route.facts.body);
    if (!read) {
      this.leaveOut(route.handler, "body: the code does not show its fields");
    }
    for (const field of read?.untyped ?? []) {
      this.leaveOut(route.handler, `body: field ${field} has no type`);
    }
    return {
      required: read !== undefined,
      content: { [contentType]: { schema: read?.schema ?? {} } },
    };
  }

  /** The type the handler declares for the JSON body, when it says something. */
  private declaredBody({ handler, callback }: ReadRoute): ts.Type | undefined {
    const index = handler.parameters.findIndex(
      (parameter) =>
        parameter?.source?.in === "body" &&
        parameter.source.contentType === JSON_TYPE &&
        parameter.modifiers.length === 0,
    );
    const declaration = callback && parametersOf(callback.node)[index];
    const declared = declaration && this.checker.getTypeAtLocation(declaration);
    return declared && !isVacuous(declared, this.checker)
      ? declared
      : undefined;
  }
}
