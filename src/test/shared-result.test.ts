import assert from "node:assert";
import type { Server } from "node:http";
import { HTTPResult } from "@antelopejs/interface-api";

import { registerHandler, unregisterHandler } from "../server";
import { close, startHttpServer, TEST_HOST } from "./http-fixture";

const PATH = "/shared-result/account";
const PREFIX_ID = "shared-result-prefix";
const HANDLER_ID = "shared-result-handler";

async function cookieFor(port: number, user?: string): Promise<string | null> {
  const response = await fetch(`http://${TEST_HOST}:${port}${PATH}`, {
    headers: user ? { "x-user": user } : undefined,
  });
  await response.text();
  return response.headers.get("set-cookie");
}

describe("A shared HTTPResult does not leak headers between requests", () => {
  let server: Server;
  let port: number;

  before(async () => {
    const shared = new HTTPResult(200, "ok");
    registerHandler(
      PREFIX_ID,
      { mode: "prefix", method: "get", location: PATH },
      ({ rawRequest, response }) => {
        const user = rawRequest.headers["x-user"];
        if (user && !Array.isArray(user)) {
          response.addHeader("Set-Cookie", `session=${user}`);
        }
      },
    );
    registerHandler(
      HANDLER_ID,
      { mode: "handler", method: "get", location: PATH },
      () => shared,
    );
    ({ server, port } = await startHttpServer());
  });

  after(async () => {
    unregisterHandler(PREFIX_ID);
    unregisterHandler(HANDLER_ID);
    await close(server);
  });

  it("does not send the first request's cookie to the second", async () => {
    const first = await cookieFor(port, "alice");
    const second = await cookieFor(port);

    assert.equal(first, "session=alice");
    assert.equal(second, null);
  });
});
