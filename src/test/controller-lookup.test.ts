import assert from "node:assert";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { GetMetadata } from "@antelopejs/interface-core";
import {
  type ComputedParameter,
  Controller as ControllerBase,
  ControllerMeta,
  HTTPResult,
  type RequestContext,
} from "@antelopejs/interface-api";

import { GetControllerInstance } from "../implementations/api";

function requestContext(): RequestContext {
  const rawRequest = new IncomingMessage(new Socket());
  return {
    rawRequest,
    rawResponse: new ServerResponse(rawRequest),
    url: new URL("http://127.0.0.1/"),
    routeParameters: {},
    response: new HTTPResult(),
  };
}

function controllerWith(provider: ComputedParameter["provider"]) {
  class Controller extends ControllerBase("") {}
  GetMetadata(Controller, ControllerMeta).computed_props.value = {
    provider,
    modifiers: [],
  };
  return Controller;
}

describe("Controller lookups within one request", () => {
  it("gives concurrent lookups the same controller", async () => {
    const Controller = controllerWith(async () => "resolved");
    const context = requestContext();

    const [first, second] = await Promise.all([
      GetControllerInstance(Controller, context),
      GetControllerInstance(Controller, context),
    ]);

    assert.ok(first === second);
  });

  it("resolves a controller again after a computed property failed", async () => {
    let attempts = 0;
    const Controller = controllerWith(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("first attempt failed");
      }
      return "second attempt";
    });
    const context = requestContext();

    await assert.rejects(
      GetControllerInstance(Controller, context),
      /first attempt failed/,
    );
    await GetControllerInstance(Controller, context);

    assert.equal(attempts, 2);
  });

  it("reads a route parameter again for each route that names it", async () => {
    class Controller extends ControllerBase("") {
      declare id?: string;
    }
    let reads = 0;
    GetMetadata(Controller, ControllerMeta).computed_props.id = {
      provider: ({ routeParameters }) => {
        reads += 1;
        return routeParameters.id;
      },
      modifiers: [async (_context, value) => value],
      source: { in: "param", name: "id" },
    };
    const context = requestContext();
    const idIn = async (routeParameters: Record<string, string>) => {
      context.routeParameters = routeParameters;
      const controller = await GetControllerInstance(Controller, context);
      assert.ok(controller instanceof Controller);
      return controller.id;
    };

    assert.equal(await idIn({}), undefined);
    assert.equal(await idIn({ id: "42" }), "42");
    assert.equal(await idIn({ id: "42", other: "1" }), "42");
    assert.equal(await idIn({}), "42");
    assert.equal(reads, 2);
  });
});
