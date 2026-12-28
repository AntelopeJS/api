import assert from "node:assert";
import { createServer, type Server } from "node:http";
import { HTTPResult } from "@antelopejs/interface-api";

import { registerHandler, requestListener, unregisterHandler } from "../server";
import { isAddressInfo } from "../port-binding";

const TEST_HOST = "127.0.0.1";
const PATH = "/shared-result/account";
const PREFIX_ID = "shared-result-prefix";
const HANDLER_ID = "shared-result-handler";

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, TEST_HOST, () => {
      const address = server.address();
      if (!isAddressInfo(address)) {
        reject(new Error("Test server did not bind a TCP port"));
        return;
      }
      resolve(address.port);
    });
  });
}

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
    server = createServer((req, res) => void requestListener(req, res, "http"));
    port = await listen(server);
  });

  after(async () => {
    unregisterHandler(PREFIX_ID);
    unregisterHandler(HANDLER_ID);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("does not send the first request's cookie to the second", async () => {
    const first = await cookieFor(port, "alice");
    const second = await cookieFor(port);

    assert.equal(first, "session=alice");
    assert.equal(second, null);
  });
});
