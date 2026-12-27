import assert from "node:assert";
import { createServer } from "node:http";
import { AsyncLocalStorage } from "node:async_hooks";
import { tracingChannel } from "node:diagnostics_channel";
import { setImmediate as nextTurn } from "node:timers/promises";
import {
  Controller as ControllerBase,
  HTTPResult,
  type RouteHandler,
} from "@antelopejs/interface-api";

import { requestListener } from "../server";
import { isAddressInfo } from "../port-binding";
import { routesProxy } from "../implementations/api";
import type { HttpRequestDiagnostics } from "../diagnostics";

const TEST_HOST = "127.0.0.1";
const FAILURE = new Error("handler failed");
const REFUSAL = new HTTPResult(403, "Forbidden");
const ORDER_ID = "http-diagnostics-order";
const BROKEN_ID = "http-diagnostics-broken";
const REFUSED_ID = "http-diagnostics-refused";

class ShopController extends ControllerBase("/diagnostics") {
  async order(this: void) {
    await nextTurn();
    return "ok";
  }

  async broken(this: void) {
    await nextTurn();
    throw FAILURE;
  }

  async refused(this: void) {
    await nextTurn();
    throw REFUSAL;
  }
}

function register(
  id: string,
  location: string,
  callback: RouteHandler["callback"],
): void {
  routesProxy.register(id, {
    mode: "handler",
    method: "get",
    location,
    callback,
    parameters: [],
    properties: {},
    controller: ShopController,
    module: "shop",
  });
}

describe("HTTP request diagnostics channel", () => {
  const channel = tracingChannel<
    HttpRequestDiagnostics,
    HttpRequestDiagnostics
  >("antelopejs.http.request");
  const incoming = new AsyncLocalStorage<string>();
  const events: {
    name: string;
    message: HttpRequestDiagnostics;
    request: string | undefined;
  }[] = [];
  const record = (name: string) => (message: HttpRequestDiagnostics) => {
    events.push({
      name,
      message: { ...message },
      request: incoming.getStore(),
    });
  };
  const subscriber = {
    start: record("start"),
    end: record("end"),
    asyncStart: record("asyncStart"),
    asyncEnd: record("asyncEnd"),
    error: record("error"),
  };
  const server = createServer((req, res) => {
    incoming.run(req.url ?? "", () => void requestListener(req, res, "http"));
  });
  let origin: string;

  before(async () => {
    await new Promise<void>((resolve) => {
      server.listen(0, TEST_HOST, resolve);
    });
    const address = server.address();
    assert(isAddressInfo(address));
    origin = `http://${TEST_HOST}:${address.port}`;
    const { order, broken, refused } = ShopController.prototype;
    register(ORDER_ID, "/diagnostics/orders/:id", order);
    register(BROKEN_ID, "/diagnostics/broken", broken);
    register(REFUSED_ID, "/diagnostics/refused", refused);
  });

  beforeEach(() => {
    events.length = 0;
    channel.subscribe(subscriber);
  });

  afterEach(() => {
    channel.unsubscribe(subscriber);
  });

  after(async () => {
    routesProxy.unregister(ORDER_ID);
    routesProxy.unregister(BROKEN_ID);
    routesProxy.unregister(REFUSED_ID);
    await new Promise((resolve) => server.close(resolve));
  });

  async function statusOf(path: string, method = "GET"): Promise<number> {
    const response = await fetch(`${origin}${path}`, { method });
    await response.arrayBuffer();
    return response.status;
  }

  function messageOf(name: string): HttpRequestDiagnostics | undefined {
    return events.find((event) => event.name === name)?.message;
  }

  it("names the registered route, controller, handler and module, not the path requested", async () => {
    assert.equal(await statusOf("/diagnostics/orders/42"), 200);

    assert.deepStrictEqual(messageOf("start"), {
      method: "GET",
      route: {
        location: "/diagnostics/orders/:id",
        controller: "ShopController",
        handler: "order",
        module: "shop",
      },
    });
  });

  it("gives the method the client sent for a HEAD request a GET route answers", async () => {
    assert.equal(await statusOf("/diagnostics/orders/42", "HEAD"), 200);

    const message = messageOf("start");
    assert.ok(message);
    assert.equal(message.method, "HEAD");
    assert.equal(message.route?.location, "/diagnostics/orders/:id");
  });

  it("publishes what a handler threw in the request's own context, and still answers 500", async () => {
    assert.equal(await statusOf("/diagnostics/broken"), 500);

    assert.deepStrictEqual(
      events.map(({ name, request }) => [name, request]),
      ["start", "end", "error", "asyncStart", "asyncEnd"].map((name) => [
        name,
        "/diagnostics/broken",
      ]),
    );
    assert.strictEqual(messageOf("error")?.error, FAILURE);
  });

  it("reports a thrown HTTPResult as an error, though it is the answer", async () => {
    assert.equal(await statusOf("/diagnostics/refused"), 403);

    assert.strictEqual(messageOf("error")?.error, REFUSAL);
  });

  it("publishes a request no route matches, without a route", async () => {
    assert.equal(await statusOf("/diagnostics/nope"), 404);

    assert.deepStrictEqual(messageOf("start"), {
      method: "GET",
      route: undefined,
    });
  });
});
