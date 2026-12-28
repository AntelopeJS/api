import assert from "node:assert";
import { join } from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";

import { openApiOf } from "./helpers/openapi-command";
import type { OpenApiDocument, Operation } from "../openapi/open-api";
import type { Schema } from "../openapi/json-schema";

const TEXT = { type: "string" };

const PLAIN = { "text/plain": { schema: TEXT } };

const LOCALE = {
  name: "x-locale",
  in: "header",
  required: false,
  schema: TEXT,
};

const TOO_LARGE = { description: "Payload Too Large", content: PLAIN };

const TOO_MANY = { description: "Too many requests", content: PLAIN };

const SIGN_IN = { description: "Sign in first", content: PLAIN };

function json(schema: Schema) {
  return { "application/json": { schema } };
}

function componentOf(name: string) {
  return { $ref: `#/components/schemas/${name}` };
}

function pathParameter(name: string) {
  return { name, in: "path", required: true, schema: TEXT };
}

let generated: OpenApiDocument | undefined;

function documentOf(): OpenApiDocument {
  generated ??= openApiOf("openapi-routes.js");
  return generated;
}

function operationOf(method: "get" | "put" | "post" | "delete", path: string) {
  const operation: Operation | undefined = new Map(
    Object.entries(documentOf().paths),
  ).get(path)?.[method];
  assert.ok(operation, `${method} ${path}`);
  const { operationId: _id, tags: _tags, ...described } = operation;
  return described;
}

describe("antelope-openapi, from the types", () => {
  it("describes what the decorators read and what the handler returns", () => {
    assert.deepEqual(operationOf("get", "/shelf/books"), {
      parameters: [
        { name: "genre", in: "query", required: false, schema: TEXT },
        {
          name: "author",
          in: "query",
          required: false,
          schema: { type: "array", items: TEXT },
        },
      ],
      responses: {
        200: {
          description: "OK",
          content: json({
            type: "object",
            properties: {
              total: { type: "number" },
              books: { type: "array", items: componentOf("Book") },
            },
            required: ["total", "books"],
          }),
        },
      },
    });
  });

  it("writes a named type once, with its optional fields and its recursion", () => {
    const { schemas } = documentOf().components;
    assert.deepEqual(schemas.Author, {
      type: "object",
      properties: { name: TEXT, born: { type: "number" } },
      required: ["name"],
    });
    assert.deepEqual(schemas.Book, {
      type: "object",
      properties: {
        id: TEXT,
        genre: { type: "string", enum: ["novel", "essay"] },
        author: componentOf("Author"),
        addedAt: TEXT,
        sequels: { type: "array", items: componentOf("Book") },
      },
      required: ["id", "genre", "author", "addedAt", "sequels"],
    });
  });

  it("describes a returned HTTPResult and an opened stream", () => {
    assert.deepEqual(operationOf("get", "/shelf/books/{id}").responses, {
      200: { description: "OK", content: json(componentOf("Book")) },
      404: {
        description: "Not Found",
        content: json({
          type: "object",
          properties: { missing: TEXT },
          required: ["missing"],
        }),
      },
    });
    assert.deepEqual(operationOf("delete", "/shelf/books/{id}").responses, {
      204: { description: "No Content" },
    });
    assert.deepEqual(operationOf("get", "/shelf/export").responses, {
      200: { description: "OK", content: { "text/csv": { schema: TEXT } } },
    });
  });
});

describe("antelope-openapi, from the code", () => {
  it("describes what an undeclared guard reads and answers, for the options it was given", () => {
    const guarded = operationOf("put", "/shelf/books/{id}");
    assert.deepEqual(guarded.parameters, [pathParameter("id"), LOCALE]);
    assert.deepEqual(guarded.security, [{ bearer: [] }]);
    assert.deepEqual(guarded.responses, {
      200: { description: "OK", content: json(componentOf("Author")) },
      401: SIGN_IN,
      403: { description: "Owners only", content: PLAIN },
      413: TOO_LARGE,
    });
  });

  it("types an unknown body from the checks its code makes", () => {
    const rate = operationOf("post", "/shelf/ratings");
    const rating = { stars: { type: "number" }, note: TEXT };
    assert.deepEqual(rate.requestBody, {
      required: true,
      content: json({ type: "object", properties: rating }),
    });
    assert.deepEqual(rate.responses, {
      200: {
        description: "OK",
        content: json({
          type: "object",
          properties: rating,
          required: ["stars", "note"],
        }),
      },
      400: { description: "Stars must be a number", content: PLAIN },
      401: SIGN_IN,
      413: TOO_LARGE,
      422: { description: "A note must be a text", content: PLAIN },
    });
  });

  it("keeps an error that an early return or a later assignment can lead to", () => {
    assert.deepEqual(operationOf("get", "/shelf/cycles/{key}").responses, {
      200: { description: "OK", content: json(componentOf("Cycle")) },
      400: { description: "Not a cycle", content: PLAIN },
      503: { description: "Closed", content: PLAIN },
    });
  });

  it("follows a table of functions through nested callbacks", () => {
    const { responses } = operationOf("post", "/shelf/shelve");
    assert.deepEqual(responses[507], {
      description: "No shelf for essays",
      content: PLAIN,
    });
  });

  it("lists what it cannot describe, and why", () => {
    const { "x-undescribed": undescribed } = documentOf();
    assert.deepEqual(
      undescribed.map(({ location, reason }) => [location, reason]),
      [
        [
          "/shelf/search",
          "handler: reads every query parameter the client sends",
        ],
        ["/shelf/echo", "answer: its type is unknown"],
        ["/shelf/echo", "body: the code does not show its fields"],
        [
          "/shelf/files/::path",
          "catch-all segment: an OpenAPI path parameter cannot hold a slash",
        ],
        ["/shelf/any-method", '"any" is not an OpenAPI method'],
        ["/shelf/live", "websocket route"],
      ],
    );
  });
});

describe("antelope-openapi, from what TypeScript erases", () => {
  it("writes a branded primitive as the primitive, not as its methods", () => {
    assert.deepEqual(documentOf().components.schemas.Loan, {
      type: "object",
      properties: { id: TEXT, days: { type: "number" } },
      required: ["id", "days"],
    });
    const { responses } = operationOf("post", "/loans/ids");
    assert.deepEqual(responses[200], { description: "OK", content: PLAIN });
  });

  it("leaves out an optional function, which JSON does not hold", () => {
    const { properties } = documentOf().components.schemas.Loan;
    assert.equal(properties?.onReturn, undefined);
  });

  it("skips a this parameter when it types the body", () => {
    const { requestBody } = operationOf("post", "/loans/notes");
    assert.deepEqual(requestBody?.content, json(componentOf("Folder")));
  });
});

describe("antelope-openapi, from names and patterns", () => {
  it("names a component with the characters OpenAPI allows", () => {
    assert.deepEqual(operationOf("get", "/loans/receipt").responses, {
      200: { description: "OK", content: json(componentOf("Receipt_")) },
    });
  });

  it("points a validator that contains itself at its component, not at the document", () => {
    const { requestBody } = operationOf("post", "/loans/folders");
    assert.deepEqual(requestBody?.content, json(componentOf("Body")));
    assert.deepEqual(documentOf().components.schemas.Body, {
      type: "object",
      properties: {
        name: TEXT,
        folders: { type: "array", items: componentOf("Body") },
      },
    });
  });

  it("reads a quoted name without its quotes", () => {
    const { parameters } = operationOf("get", "/loans/locale");
    assert.deepEqual(parameters, [LOCALE]);
    const { responses } = operationOf("post", "/loans/actions");
    assert.deepEqual(responses[409], {
      description: "Already given back",
      content: PLAIN,
    });
  });

  it("follows a nested pattern to the header it reads", () => {
    const { security } = operationOf("get", "/loans/member");
    assert.deepEqual(security, [{ authorization: [] }]);
  });
});

describe("antelope-openapi, around a route", () => {
  it("starts every path with one slash, as the server matches it", () => {
    for (const path of Object.keys(documentOf().paths)) {
      assert.match(path, /^(?:\/[^/]+)+$/);
    }
  });

  it("gives a route the prefixes that run before it, and no longer one", () => {
    const { responses } = operationOf("get", "/branches");
    assert.deepEqual(responses, {
      200: { description: "OK", content: PLAIN },
      429: TOO_MANY,
    });
  });

  it("describes what a prefix declares that it reads", () => {
    const loans = operationOf("get", "/branches/{branch}/loans");
    assert.deepEqual(loans.parameters, [
      pathParameter("branch"),
      { ...LOCALE, name: "x-branch-key" },
    ]);
    assert.deepEqual(loans.responses, {
      200: { description: "OK", content: PLAIN },
      403: { description: "No branch key", content: PLAIN },
      429: TOO_MANY,
    });
  });
});

describe("antelope-openapi, on a module without a main file", () => {
  it("loads the entry the command names", () => {
    const module = mkdtempSync(join(__dirname, "no-main-"));
    const manifest = JSON.stringify({ name: "no-main", version: "1.0.0" });
    writeFileSync(join(module, "package.json"), manifest);
    const project = {
      files: ["package.json"],
      compilerOptions: { resolveJsonModule: true, noLib: true, types: [] },
    };
    writeFileSync(join(module, "tsconfig.json"), JSON.stringify(project));
    try {
      const { info } = openApiOf("openapi-routes.js", module);
      assert.deepEqual(info, { title: "no-main", version: "1.0.0" });
    } finally {
      rmSync(module, { recursive: true });
    }
  });
});
