import assert from "node:assert";
import type { PassThrough } from "node:stream";
import { MakeParameterDecorator } from "@antelopejs/interface-core/decorators";
import {
  Controller,
  Delete,
  Get,
  getRegisteredRouteHandlers,
  JSONBody,
  MultiParameter,
  Parameter,
  Post,
  Put,
  type QueryValue,
  Route,
  SetParameterProvider,
  WebsocketHandler,
  WriteStream,
} from "@antelopejs/interface-api";

import { describeRoutes } from "../openapi";

const DOCUMENT_URL = "http://127.0.0.1:5010/openapi.json";

const INFO = { title: "api-test", version: "1.2.3" };

const TEXT = { type: "string" };

const Undeclared = MakeParameterDecorator((target, key, index) =>
  SetParameterProvider(target, key, index, () => "undeclared"),
);

const guardKey = Symbol("guard");

class ShelfController extends Controller("/openapi-shelf") {
  @Parameter("X-Locale", "header")
  declare locale: string | undefined;

  @Get(":id")
  read(
    @Parameter("id") _id: string,
    @Parameter("fields", "query") _fields: QueryValue,
    @MultiParameter("tag") _tags: string[],
  ) {}

  @Put(":bookId")
  replace(
    @Parameter("bookId") _id: string,
    @JSONBody() _body: { title: string },
  ) {}

  @Get(":other")
  shadowed() {}

  @Delete("file-:name.txt")
  remove(@Parameter("authorization", "header") _token: string | undefined) {}

  @Get("export/all")
  export(@WriteStream("text/csv") _out: PassThrough) {}

  @Post("custom")
  custom(@Undeclared() _value: string) {}

  @Get("files/::path")
  catchAll() {}

  @Route("handler", "any", "every-method")
  everyMethod() {}

  @WebsocketHandler("live")
  live() {}
}

class GuardedController extends Controller("/openapi-guarded") {
  @Get("vault")
  vault() {}
}

SetParameterProvider(
  GuardedController.prototype,
  guardKey,
  undefined,
  () => "guard",
);

const NAME = ShelfController.name;

const LOCALE = {
  name: "x-locale",
  in: "header",
  required: false,
  schema: TEXT,
};

function pathParameter(name: string) {
  return { name, in: "path", required: true, schema: TEXT };
}

function operation(
  handler: string,
  content?: Record<string, { schema: typeof TEXT }>,
) {
  return {
    operationId: `${NAME}.${handler}`,
    tags: [NAME],
    responses: {
      "200": {
        description: `What ${NAME}.${handler} returns`,
        ...(content && { content }),
      },
    },
  };
}

function describeRegisteredRoutes() {
  return describeRoutes(
    INFO,
    getRegisteredRouteHandlers().map(({ handler }) => handler),
  );
}

describe("OpenAPI document", () => {
  const document = describeRegisteredRoutes();

  function shelfPaths() {
    return Object.fromEntries(
      Object.entries(document.paths).filter(([path]) =>
        path.startsWith("/openapi-shelf"),
      ),
    );
  }

  it("is served at /openapi.json with the configured title and version", async () => {
    const response = await fetch(DOCUMENT_URL);
    assert.equal(response.headers.get("content-type"), "application/json");
    assert.deepEqual(
      JSON.parse(await response.text()),
      describeRegisteredRoutes(),
    );
    assert.equal(document.openapi, "3.1.1");
    assert.deepEqual(document.info, INFO);
  });

  it("describes each served route once, with what its decorators read", () => {
    assert.deepEqual(shelfPaths(), {
      "/openapi-shelf/{id}": {
        get: {
          ...operation("read"),
          parameters: [
            pathParameter("id"),
            { name: "fields", in: "query", required: false, schema: TEXT },
            {
              name: "tag",
              in: "query",
              required: false,
              schema: { type: "array", items: TEXT },
            },
            LOCALE,
          ],
        },
        put: {
          ...operation("replace"),
          parameters: [pathParameter("id"), LOCALE],
          requestBody: { content: { "application/json": { schema: {} } } },
        },
      },
      "/openapi-shelf/file-{name}.txt": {
        delete: {
          ...operation("remove"),
          parameters: [pathParameter("name"), LOCALE],
          security: [{ authorization: [] }, {}],
        },
      },
      "/openapi-shelf/export/all": {
        get: {
          ...operation("export", { "text/csv": { schema: TEXT } }),
          parameters: [LOCALE],
        },
      },
      "/openapi-shelf/custom": {
        post: { ...operation("custom"), parameters: [LOCALE] },
      },
    });
    assert.deepEqual(document.components, {
      securitySchemes: {
        authorization: { type: "apiKey", in: "header", name: "Authorization" },
      },
    });
  });

  it("lists the provider that a class decorator sets under a symbol", () => {
    assert.deepEqual(
      document["x-undescribed"].filter(
        ({ location }) => location === "/openapi-guarded/vault",
      ),
      [
        {
          handler: "GuardedController.vault",
          location: "/openapi-guarded/vault",
          reason:
            "property Symbol(guard): its decorator does not say what it reads",
        },
      ],
    );
  });

  it("lists what it leaves out", () => {
    assert.deepEqual(
      document["x-undescribed"]
        .filter(({ handler }) => handler.startsWith(NAME))
        .map(({ handler, reason }) => [handler.split(".")[1], reason]),
      [
        ["custom", "parameter 0: its decorator does not say what it reads"],
        [
          "catchAll",
          "catch-all segment: an OpenAPI path parameter cannot hold a slash",
        ],
        ["everyMethod", '"any" is not an OpenAPI method'],
        ["live", "websocket route"],
      ],
    );
  });
});
