import assert from "node:assert";
import type { Server } from "node:http";

import { HTTPResult, IsHTTPResult } from "@antelopejs/interface-api";

import { registerHandler, unregisterHandler } from "../server";
import { close, startHttpServer } from "./http-fixture";

function foreignResult(status: number, body: string): HTTPResult {
  const foreignPrototype = Object.defineProperties(
    {},
    Object.getOwnPropertyDescriptors(HTTPResult.prototype),
  );
  const result: unknown = Object.setPrototypeOf(
    new HTTPResult(status, body),
    foreignPrototype,
  );
  assert.strictEqual(Object.getPrototypeOf(result), foreignPrototype);
  assert.ok(IsHTTPResult(result));
  return result;
}

describe("HTTPResult from another interface-api copy", () => {
  let server: Server;
  let baseUrl: string;

  before(async () => {
    ({ server, baseUrl } = await startHttpServer());
  });

  after(async () => {
    unregisterHandler("foreign-result");
    await close(server);
  });

  it("answers with the status and body of a foreign result instead of a 200 JSON dump", async () => {
    registerHandler(
      "foreign-result",
      { mode: "handler", method: "GET", location: "/foreign" },
      () => foreignResult(418, "teapot"),
    );

    const response = await fetch(`${baseUrl}/foreign`);

    assert.strictEqual(response.status, 418);
    assert.strictEqual(await response.text(), "teapot");
  });
});
