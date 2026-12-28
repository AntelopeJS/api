import assert from "node:assert";
import { createServer, type Server } from "node:http";
import { HTTPResult } from "@antelopejs/interface-api";

import { registerHandler, requestListener, unregisterHandler } from "../server";
import { isAddressInfo } from "../port-binding";

const TEST_HOST = "127.0.0.1";
const PREFIX_ID = "encoded-path-prefix";
const HANDLER_ID = "encoded-path-handler";
const STATIC_ID = "encoded-path-static";

const SYMBOL_ID = "encoded-path-symbol";

/** Locations of a guard, each with the spellings a request can give the same path. */
const ENCODED_GUARDS = {
  "caf%C3%A9": ["caf%C3%A9", "caf%c3%a9", "%63af%C3%a9"],
  "na%c3%afve": ["na%c3%afve", "na%C3%AFve"],
  "%73ecret": ["%73ecret", "secret"],
  "a%3Ab": ["a%3Ab", "a%3ab", "a:b"],
  thé: ["th%C3%A9", "th%c3%a9", "thé"],
  "my files": ["my%20files"],
  "my file-:id": ["my%20file-1", "my%20file%2d1"],
  ":id my file": ["1%20my%20file"],
  ":first :last": ["ada%20lovelace"],
  "a|b": ["a|b", "a%7Cb", "a%7cb"],
};

const IDS = [PREFIX_ID, HANDLER_ID, STATIC_ID, SYMBOL_ID];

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

async function get(port: number, target: string) {
  const response = await fetch(`http://${TEST_HOST}:${port}${target}`);
  return { status: response.status, body: await response.text() };
}

describe("A percent escape cannot slip a request past a guard", () => {
  let server: Server;
  let port: number;

  before(async () => {
    registerHandler(
      PREFIX_ID,
      { mode: "prefix", method: "get", location: "/guard/private" },
      () => new HTTPResult(403, "forbidden"),
    );
    registerHandler(
      SYMBOL_ID,
      { mode: "prefix", method: "get", location: "/guard/@team+ops" },
      () => new HTTPResult(403, "forbidden"),
    );
    registerHandler(
      HANDLER_ID,
      { mode: "handler", method: "get", location: "/guard/::path" },
      ({ routeParameters }) => routeParameters.path,
    );
    registerHandler(
      STATIC_ID,
      { mode: "handler", method: "get", location: "/admin" },
      () => "admin",
    );
    server = createServer((req, res) => void requestListener(req, res, "http"));
    port = await listen(server);
  });

  after(async () => {
    IDS.forEach(unregisterHandler);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("applies a prefix to a path whose letters are percent encoded", async () => {
    const plain = await get(port, "/guard/private/x");
    const encoded = await get(port, "/guard/%70rivate/x");

    assert.deepEqual(plain, { status: 403, body: "forbidden" });
    assert.deepEqual(encoded, { status: 403, body: "forbidden" });
  });

  it("applies a prefix to a path whose symbols are percent encoded", async () => {
    for (const segment of ["@team+ops", "%40team+ops", "@team%2Bops"]) {
      const { status } = await get(port, `/guard/${segment}/x`);
      assert.equal(status, 403, segment);
    }
  });

  it("applies a prefix to every spelling of its location", async () => {
    for (const [location, spellings] of Object.entries(ENCODED_GUARDS)) {
      registerHandler(
        location,
        { mode: "prefix", method: "get", location: `/guard/${location}` },
        () => new HTTPResult(403, "forbidden"),
      );
      const statuses = await Promise.all(
        spellings.map(async (spelling) => [
          spelling,
          (await get(port, `/guard/${spelling}/x`)).status,
        ]),
      );
      unregisterHandler(location);
      assert.deepEqual(
        statuses,
        spellings.map((spelling) => [spelling, 403]),
      );
    }
  });

  it("matches a static route in every spelling of its location", async () => {
    const id = "encoded-path-static-escape";
    for (const location of ["/men%c3%bc", "/menü"]) {
      registerHandler(
        id,
        { mode: "handler", method: "get", location },
        () => "menu",
      );
      const { body } = await get(port, "/men%C3%BC");
      unregisterHandler(id);
      assert.equal(body, "menu", location);
    }
  });

  it("stops matching a removed location, however it was written", async () => {
    const id = "encoded-path-removed";
    for (const [location, target] of [
      ["/men%c3%bc", "/men%C3%BC"],
      ["/menü", "/men%C3%BC"],
      ["/menus/::path/menü", "/menus/a/men%C3%BC"],
    ]) {
      registerHandler(
        id,
        { mode: "handler", method: "get", location },
        () => "menu",
      );
      const before = await get(port, target);
      unregisterHandler(id);
      const after = await get(port, target);
      assert.deepEqual([before.status, after.status], [200, 404], location);
    }
  });

  it("gives a parameter the characters the client sent", async () => {
    const { body } = await get(port, "/guard/thè|[x]/caf%c3%a9");
    assert.equal(body, "thè|[x]/café");
  });

  it("does not form a new escape out of a malformed one", async () => {
    assert.equal(
      (await get(port, "/guard/%%370rivate/x")).body,
      "%%370rivate/x",
    );
  });

  it("matches a static route whose letters are percent encoded", async () => {
    assert.deepEqual(await get(port, "/%61dmin"), {
      status: 200,
      body: "admin",
    });
  });

  it("does not give a catch-all an encoded slash as a separator the guard never saw", async () => {
    assert.equal(
      (await get(port, "/guard/private%2Fx%20y")).body,
      "private%2Fx y",
    );
    assert.equal((await get(port, "/guard/a%2fb/c")).body, "a%2Fb/c");
  });
});
