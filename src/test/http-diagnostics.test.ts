import assert from "node:assert";
import { createServer } from "node:http";
import { AsyncLocalStorage } from "node:async_hooks";
import { setImmediate as nextTurn } from "node:timers/promises";

import { registerHandler, requestListener, unregisterHandler } from "../server";
import { type HttpRequestDiagnostics, HttpRequests } from "../diagnostics";
import { isAddressInfo } from "../port-binding";

const TEST_HOST = "127.0.0.1";
const FAILURE = new Error("handler failed");
const LOCATIONS = ["/traced/static", "/traced/:id", "/traced/fail/:id"];

describe("HTTP request diagnostics channel", () => {
  const traced = new AsyncLocalStorage<HttpRequestDiagnostics>();
  const published: HttpRequestDiagnostics[] = [];
  const seen: (HttpRequestDiagnostics | undefined)[] = [];
  const server = createServer((incoming, response) => {
    void requestListener(incoming, response, "http");
  });
  let origin: string;

  before(async () => {
    await new Promise<void>((resolve) => {
      server.listen(0, TEST_HOST, resolve);
    });
    const address = server.address();
    assert(isAddressInfo(address));
    origin = `http://${TEST_HOST}:${address.port}`;
    for (const location of LOCATIONS) {
      registerHandler(
        location,
        { mode: "handler", method: "get", location },
        async () => {
          await nextTurn();
          seen.push(traced.getStore());
          if (location.includes("fail")) {
            throw FAILURE;
          }
          return "ok";
        },
      );
    }
    HttpRequests.start.bindStore(traced, (request) => {
      published.push(request);
      return request;
    });
  });

  after(async () => {
    HttpRequests.start.unbindStore(traced);
    LOCATIONS.forEach(unregisterHandler);
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    published.length = 0;
    seen.length = 0;
  });

  async function storeDuring(path: string) {
    await (await fetch(`${origin}${path}`)).text();
    const [store] = seen;
    assert(store);
    return store;
  }

  it("keeps the bound store through a handler's await, with the location of a static route", async () => {
    const { context, route } = await storeDuring("/traced/static");
    assert.strictEqual(route, "/traced/static");
    assert.strictEqual(context.url.pathname, "/traced/static");
  });

  it("names a dynamic route by its registered location, not by the path requested", async () => {
    const { route } = await storeDuring("/traced/42");
    assert.strictEqual(route, "/traced/:id");
  });

  it("carries what a handler threw", async () => {
    const { context } = await storeDuring("/traced/fail/42");
    assert.strictEqual(context.error, FAILURE);
  });

  it("publishes a request no handler matches without a route", async () => {
    await (await fetch(`${origin}/untraced`)).text();
    assert.deepStrictEqual(
      published.map(({ route }) => route),
      [undefined],
    );
  });
});
