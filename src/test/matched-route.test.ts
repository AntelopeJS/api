import assert from "node:assert";
import { WebSocket } from "ws";
import { createServer, type Server } from "node:http";
import {
  Controller as ControllerBase,
  HandlerPriority,
  type RegisteredRouteHandler,
  type RouteHandler,
} from "@antelopejs/interface-api";

import { isAddressInfo } from "../port-binding";
import { routesProxy } from "../implementations/api";
import {
  registerHandler,
  requestListener,
  unregisterHandler,
  upgradeListener,
} from "../server";

const TEST_HOST = "127.0.0.1";
const BASE = "/matched-route";
const PREFIX_ID = "matched-route-prefix";
const MONITOR_ID = "matched-route-monitor";

interface Reading {
  prefix?: RegisteredRouteHandler;
  monitor?: RegisteredRouteHandler;
}

const routes = new Map<string, RouteHandler>();
let reading: Reading = {};
let onMonitor: () => void = () => {};
let server: Server;
let port: number;

function listen(target: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    target.once("error", reject);
    target.listen(0, TEST_HOST, () => {
      const address = target.address();
      if (!isAddressInfo(address)) {
        reject(new Error("Test server did not bind a TCP port"));
        return;
      }
      resolve(address.port);
    });
  });
}

function register(
  id: string,
  mode: "handler" | "websocket",
  location: string,
): void {
  const handler: RouteHandler = {
    mode,
    method: "get",
    location,
    callback: (): string => id,
    parameters: [],
    properties: {},
    controller: class extends ControllerBase("") {},
  };
  routes.set(id, handler);
  routesProxy.register(id, handler);
}

function entry(id: string): RegisteredRouteHandler {
  const handler = routes.get(id);
  assert.ok(handler);
  return { id, handler };
}

async function request(method: string, path: string): Promise<number> {
  const response = await fetch(`http://${TEST_HOST}:${port}${path}`, {
    method,
  });
  await response.arrayBuffer();
  return response.status;
}

function openSocket(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const monitored = new Promise<void>((done) => {
      onMonitor = done;
    });
    const socket = new WebSocket(`ws://${TEST_HOST}:${port}${path}`);
    socket.on("error", reject);
    socket.on("open", () => {
      socket.close();
      void monitored.then(resolve);
    });
  });
}

describe("Matched route", () => {
  before(async () => {
    server = createServer((req, res) => {
      void requestListener(req, res, "http");
    });
    server.on("upgrade", (req, socket, head) => {
      void upgradeListener(req, socket, head, "ws");
    });
    port = await listen(server);
    register("matched-route-user", "handler", `${BASE}/users/:id`);
    register("matched-route-socket", "websocket", `${BASE}/socket`);
    registerHandler(
      PREFIX_ID,
      { mode: "prefix", location: BASE, priority: HandlerPriority.HIGHEST },
      (context) => {
        reading.prefix = context.matchedRoute;
      },
    );
    registerHandler(
      MONITOR_ID,
      { mode: "monitor", location: BASE },
      (context) => {
        reading.monitor = context.matchedRoute;
        onMonitor();
      },
    );
  });

  beforeEach(() => {
    reading = {};
  });

  after(() => {
    unregisterHandler(PREFIX_ID);
    unregisterHandler(MONITOR_ID);
    for (const id of routes.keys()) {
      routesProxy.unregister(id);
    }
    server.closeAllConnections();
    server.close();
  });

  it("names the HTTP route to prefixes and monitors, not only to the handler", async () => {
    assert.equal(await request("GET", `${BASE}/users/42`), 200);

    const route = entry("matched-route-user");
    assert.deepStrictEqual(reading, { prefix: route, monitor: route });
  });

  it("names the GET route for a HEAD request, not the absent HEAD route", async () => {
    assert.equal(await request("HEAD", `${BASE}/users/42`), 200);

    const route = entry("matched-route-user");
    assert.deepStrictEqual(reading, { prefix: route, monitor: route });
  });

  it("names the WebSocket route, not only HTTP ones", async () => {
    await openSocket(`${BASE}/socket`);

    const route = entry("matched-route-socket");
    assert.deepStrictEqual(reading, { prefix: route, monitor: route });
  });

  it("is undefined when no route matches, not the previous request's route", async () => {
    await request("GET", `${BASE}/users/42`);
    assert.deepStrictEqual(reading.monitor, entry("matched-route-user"));
    reading = {};

    assert.equal(await request("GET", `${BASE}/nope`), 404);

    assert.deepStrictEqual(reading, { monitor: undefined });
  });
});
