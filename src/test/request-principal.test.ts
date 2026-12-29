import assert from "node:assert";
import { setTimeout as delay } from "node:timers/promises";
import type { Server } from "node:http";
import {
  type ComputedParameter,
  Controller as ControllerBase,
  getRequestPrincipal,
} from "@antelopejs/interface-api";

import { routesProxy } from "../implementations/api";
import { close, startHttpServer } from "./http-fixture";

const ACTOR_HEADER = "x-actor";
const ROUTE_ID = "request-principal";

let server: Server;
let baseUrl: string;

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

async function readPrincipal(actor?: string): Promise<string> {
  const response = await fetch(`${baseUrl}/principal`, {
    headers: actor ? { [ACTOR_HEADER]: actor } : undefined,
  });
  assert.equal(response.status, 200);
  return response.text();
}

describe("Request principal", () => {
  before(async () => {
    ({ server, baseUrl } = await startHttpServer());
    routesProxy.register(ROUTE_ID, {
      mode: "handler",
      method: "get",
      location: "/principal",
      callback: async () => ({
        route: getRequestPrincipal()?.id,
        service: await auditService(),
      }),
      parameters: [authenticatingParameter()],
      properties: {},
      controller: class extends ControllerBase("") {},
    });
  });

  after(async () => {
    routesProxy.unregister(ROUTE_ID);
    await close(server);
  });

  it("is the same for a route and the async service it calls, per request", async () => {
    const actors = ["member-1", "agent-2", "automation-3"];

    const bodies = await Promise.all(actors.map(readPrincipal));

    assert.deepEqual(
      bodies,
      actors.map((actor) => JSON.stringify({ route: actor, service: actor })),
    );
  });

  it("is none in a request that sets no principal", async () => {
    assert.equal(await readPrincipal(), "{}");
  });
});
