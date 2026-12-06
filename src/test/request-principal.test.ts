import assert from "node:assert";
import { setTimeout as delay } from "node:timers/promises";
import { createServer, type Server } from "node:http";
import {
  type ComputedParameter,
  Controller as ControllerBase,
  getRequestPrincipal,
  type RouteHandler,
} from "@antelopejs/interface-api";

import { requestListener } from "../server";
import { routesProxy } from "../implementations/api";
import { isAddressInfo } from "../port-binding";

const TEST_HOST = "127.0.0.1";
const ACTOR_HEADER = "x-actor";

interface PrincipalReads {
  route?: string;
  service?: string;
}

const routeIds: string[] = [];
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

function close(target: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    target.close((error) => (error ? reject(error) : resolve()));
  });
}

/** An authentication parameter: it sets the principal from the actor header, as an auth module would. */
function authenticatingParameter(): ComputedParameter {
  return {
    provider: (context) => {
      const actor = context.rawRequest.headersDistinct[ACTOR_HEADER]?.[0];
      if (actor) {
        context.principal = { id: actor };
      }
      return undefined;
    },
    modifiers: [],
  };
}

async function auditService(): Promise<string | undefined> {
  await delay(5);
  return getRequestPrincipal()?.id;
}

function register(location: string): void {
  const id = `request-principal-${routeIds.length}`;
  routeIds.push(id);
  const handler: RouteHandler = {
    mode: "handler",
    method: "get",
    location,
    callback: async (): Promise<string> => {
      const route = getRequestPrincipal()?.id;
      const service = await auditService();
      return reads({ route, service });
    },
    parameters: [authenticatingParameter()],
    properties: {},
    controller: class extends ControllerBase("") {},
  };
  routesProxy.register(id, handler);
}

function reads(principalReads: PrincipalReads): string {
  return JSON.stringify(principalReads);
}

async function readPrincipal(actor?: string): Promise<string> {
  const response = await fetch(`http://${TEST_HOST}:${port}/principal`, {
    headers: actor ? { [ACTOR_HEADER]: actor } : undefined,
  });
  assert.equal(response.status, 200);
  return response.text();
}

describe("Request principal", () => {
  before(async () => {
    server = createServer((req, res) => {
      void requestListener(req, res, "http");
    });
    port = await listen(server);
    register("/principal");
  });

  after(async () => {
    for (const id of routeIds) {
      routesProxy.unregister(id);
    }
    await close(server);
  });

  it("is the same for a route and the async service it calls, per request", async () => {
    const actors = ["member-1", "agent-2", "automation-3"];

    const bodies = await Promise.all(actors.map(readPrincipal));

    assert.deepEqual(
      bodies,
      actors.map((actor) => reads({ route: actor, service: actor })),
    );
  });

  it("is none in a request that sets no principal", async () => {
    assert.equal(await readPrincipal(), reads({}));
  });

  it("is none outside a request", async () => {
    await readPrincipal("member-1");

    assert.equal(getRequestPrincipal(), undefined);
  });
});
