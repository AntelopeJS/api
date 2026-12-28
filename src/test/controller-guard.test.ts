import assert from "node:assert";
import { createServer, type Server } from "node:http";
import {
  type ComputedParameter,
  Controller as ControllerBase,
  HTTPResult,
  type RouteHandler,
} from "@antelopejs/interface-api";

import { requestListener } from "../server";
import { isAddressInfo } from "../port-binding";
import { routesProxy } from "../implementations/api";

const TEST_HOST = "127.0.0.1";
const USER = "alice";

interface GuardedController {
  seen?: string;
  user?: string;
}

const userGuard: ComputedParameter = {
  provider: ({ rawRequest }) => {
    const user = rawRequest.headers["x-user"];
    if (!user) {
      throw new HTTPResult(401, "guard");
    }
    return user;
  },
  modifiers: [],
};

describe("The computed properties of routes that share a controller", () => {
  let server: Server;
  let baseUrl: string;
  const routeIds: string[] = [];

  function register(
    route: Pick<RouteHandler, "controller" | "location" | "callback"> &
      Partial<RouteHandler>,
  ): void {
    const id = `controller-guard-${routeIds.length}`;
    routeIds.push(id);
    routesProxy.register(id, {
      mode: "handler",
      method: "get",
      parameters: [],
      properties: {},
      ...route,
    });
  }

  async function get(path: string, user?: string) {
    const response = await fetch(`${baseUrl}${path}`, {
      headers: user ? { "x-user": user } : undefined,
    });
    return { status: response.status, body: await response.text() };
  }

  before(async () => {
    server = createServer((req, res) => void requestListener(req, res, "http"));
    await new Promise<void>((resolve) => server.listen(0, TEST_HOST, resolve));
    const address = server.address();
    assert.ok(isAddressInfo(address));
    baseUrl = `http://${TEST_HOST}:${address.port}`;
  });

  after(async () => {
    routeIds.forEach((id) => routesProxy.unregister(id));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("keeps the guard of a route once another route without it has answered", async () => {
    const controller = class extends ControllerBase("") {};
    register({
      controller,
      location: "/controller-guard/private",
      properties: { user: userGuard },
      callback(this: GuardedController) {
        return `private of ${this.user}`;
      },
    });
    register({
      controller,
      location: "/controller-guard/open",
      callback: () => "open",
    });

    assert.equal((await get("/controller-guard/private")).status, 401);
    assert.equal((await get("/controller-guard/open")).status, 200);

    assert.deepEqual(await get("/controller-guard/private"), {
      status: 401,
      body: "guard",
    });
    assert.deepEqual(await get("/controller-guard/private", USER), {
      status: 200,
      body: `private of ${USER}`,
    });
  });

  it("runs the guard of a route after a prefix without it, on the same controller", async () => {
    const controller = class extends ControllerBase("") {};
    const location = "/controller-guard/after-prefix";
    register({
      controller,
      location,
      mode: "prefix",
      callback(this: GuardedController) {
        this.seen = "prefix";
      },
    });
    register({
      controller,
      location,
      properties: { user: userGuard },
      callback(this: GuardedController) {
        return `${this.seen}, ${this.user}`;
      },
    });

    assert.equal((await get(location)).status, 401);
    assert.deepEqual(await get(location, USER), {
      status: 200,
      body: `prefix, ${USER}`,
    });
  });
});
