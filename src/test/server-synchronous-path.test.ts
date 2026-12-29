import { WebSocket } from "ws";
import assert from "node:assert";
import * as http from "node:http";
import { HandlerPriority, HTTPResult } from "@antelopejs/interface-api";

import {
  type RouteCallback,
  registerHandler,
  requestListener,
  unregisterHandler,
  upgradeListener,
} from "../server";
import type { RouteDefinition } from "../route-table";
import { countedThenable, nullPrototypeThenable } from "./thenable";
import { close, listen, TEST_HOST } from "./http-fixture";

const SERVER_ERROR_STATUS = 500;

interface TestResponse {
  body: string;
  headers: http.IncomingHttpHeaders;
  status: number;
}

interface RequestOptions {
  method?: string;
  path?: string;
}

function laterTickThenable(onSettle: () => void): PromiseLike<undefined> {
  return nullPrototypeThenable(
    () =>
      new Promise<undefined>((resolve) => {
        setImmediate(() => {
          onSettle();
          resolve(undefined);
        });
      }),
  );
}

function rejectedThenable(error: Error): PromiseLike<never> {
  return nullPrototypeThenable(() => Promise.reject(error));
}

function sendRequest(
  port: number,
  options: RequestOptions = {},
): Promise<TestResponse> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: TEST_HOST,
        port,
        method: options.method ?? "GET",
        path: options.path ?? "/sync",
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            body: Buffer.concat(chunks).toString(),
            headers: response.headers,
            status: response.statusCode ?? 0,
          }),
        );
      },
    );
    request.on("error", reject);
    request.end();
  });
}

const routeIds: string[] = [];

let server: http.Server;

let port: number;

let listenerResult: unknown;

function register(
  id: string,
  route: RouteDefinition,
  callback: RouteCallback,
): void {
  routeIds.push(id);
  registerHandler(id, route, callback);
}

function synchronousOrderCases(): void {
  it("continues in order when each phase returns a promise or thenable", async () => {
    const order: string[] = [];
    const handlerResult = countedThenable("async-ok");
    register(
      "async-prefix",
      { mode: "prefix", method: "GET", location: "/async" },
      () =>
        Promise.resolve().then(() => {
          order.push("prefix");
        }),
    );
    register(
      "thenable-handler",
      { mode: "handler", method: "GET", location: "/async" },
      () => {
        order.push("handler");
        return handlerResult.value;
      },
    );
    register(
      "thenable-postfix",
      { mode: "postfix", method: "GET", location: "/async" },
      () => {
        order.push("postfix");
        return laterTickThenable(() => order.push("postfix-settled"));
      },
    );
    register(
      "async-monitor",
      { mode: "monitor", method: "GET", location: "/async" },
      () => Promise.resolve().then(() => order.push("monitor")),
    );

    const response = await sendRequest(port, { path: "/async" });

    assert.equal(response.body, "async-ok");
    assert.ok(listenerResult instanceof Promise);
    assert.equal(handlerResult.readCount(), 1);
    assert.deepEqual(order, [
      "prefix",
      "handler",
      "postfix",
      "postfix-settled",
      "monitor",
    ]);
  });
}

function priorityAndErrorCases(): void {
  it("preserves priorities, dynamic parameters, and early responses", async () => {
    const order: string[] = [];
    register(
      "priority-low",
      {
        mode: "prefix",
        method: "GET",
        location: "/priority/:id",
        priority: HandlerPriority.LOW,
      },
      () => order.push("low"),
    );
    register(
      "priority-high",
      {
        mode: "prefix",
        method: "GET",
        location: "/priority/:id",
        priority: HandlerPriority.HIGH,
      },
      (context) => {
        order.push(`high:${context.routeParameters.id}`);
        return new HTTPResult(202, "early");
      },
    );
    register(
      "skipped-handler",
      { mode: "handler", method: "GET", location: "/priority/:id" },
      () => {
        order.push("handler");
      },
    );
    register(
      "early-monitor",
      { mode: "monitor", method: "GET", location: "/priority/:id" },
      () => {
        order.push("monitor");
      },
    );

    const response = await sendRequest(port, { path: "/priority/42" });

    assert.equal(response.status, 202);
    assert.equal(response.body, "early");
    assert.deepEqual(order, ["high:42", "monitor"]);
  });

  it("turns synchronous throws and asynchronous rejections into errors", async () => {
    const errors: unknown[] = [];
    register(
      "throw-handler",
      { mode: "handler", method: "GET", location: "/throw" },
      () => {
        throw new Error("sync failure");
      },
    );
    register(
      "throw-monitor",
      { mode: "monitor", method: "GET", location: "/throw" },
      (context) => {
        errors.push(context.error);
      },
    );
    register(
      "reject-handler",
      { mode: "handler", method: "GET", location: "/reject" },
      () => Promise.reject(new Error("async failure")),
    );
    register(
      "reject-monitor",
      { mode: "monitor", method: "GET", location: "/reject" },
      (context) => {
        errors.push(context.error);
      },
    );
    register(
      "thenable-reject",
      { mode: "handler", method: "GET", location: "/thenable-reject" },
      () => rejectedThenable(new Error("thenable failure")),
    );

    const thrown = await sendRequest(port, { path: "/throw" });
    const rejected = await sendRequest(port, { path: "/reject" });
    const thenable = await sendRequest(port, { path: "/thenable-reject" });

    assert.equal(thrown.status, SERVER_ERROR_STATUS);
    assert.equal(thrown.body, "sync failure");
    assert.equal(rejected.status, SERVER_ERROR_STATUS);
    assert.equal(rejected.body, "async failure");
    assert.equal(thenable.status, SERVER_ERROR_STATUS);
    assert.equal(thenable.body, "thenable failure");
    const [syncError, asyncError] = errors;
    assert.ok(syncError instanceof Error);
    assert.equal(syncError.message, "sync failure");
    assert.ok(asyncError instanceof Error);
    assert.equal(asyncError.message, "async failure");
  });
}

function monitorAndDispatchCases(): void {
  it("isolates monitor failures and continues remaining monitors", async () => {
    const order: string[] = [];
    const originalConsoleError = console.error;
    console.error = () => undefined;
    register(
      "monitor-handler",
      { mode: "handler", method: "GET", location: "/monitors" },
      () => "ok",
    );
    register(
      "monitor-throw",
      {
        mode: "monitor",
        method: "GET",
        location: "/monitors",
        priority: HandlerPriority.HIGH,
      },
      () => {
        order.push("throw");
        throw new Error("ignored");
      },
    );
    register(
      "monitor-reject",
      {
        mode: "monitor",
        method: "GET",
        location: "/monitors",
        priority: HandlerPriority.NORMAL,
      },
      () => {
        order.push("reject");
        return Promise.reject(new Error("ignored"));
      },
    );
    register(
      "monitor-final",
      {
        mode: "monitor",
        method: "GET",
        location: "/monitors",
        priority: HandlerPriority.LOW,
      },
      () => order.push("final"),
    );

    try {
      const response = await sendRequest(port, { path: "/monitors" });
      assert.equal(response.body, "ok");
      assert.deepEqual(order, ["throw", "reject", "final"]);
    } finally {
      console.error = originalConsoleError;
    }
  });

  it("preserves OPTIONS prefix handling", async () => {
    register(
      "options-prefix",
      { mode: "prefix", method: "OPTIONS", location: "/options" },
      () => new HTTPResult(204, null),
    );

    const options = await sendRequest(port, {
      method: "OPTIONS",
      path: "/options",
    });

    assert.equal(options.status, 204);
  });
}

function websocketCases(): void {
  it("does not alter WebSocket prefix, handler, and monitor ordering", async () => {
    const order: string[] = [];
    register(
      "ws-prefix",
      { mode: "prefix", method: "GET", location: "/socket" },
      () => {
        order.push("prefix");
      },
    );
    register(
      "ws-handler",
      { mode: "websocket", method: "GET", location: "/socket" },
      (context) => {
        order.push("handler");
        assert.ok(context.connection);
        context.connection.send("connected");
      },
    );
    register(
      "ws-monitor",
      { mode: "monitor", method: "GET", location: "/socket" },
      () => {
        order.push("monitor");
      },
    );

    const message = await new Promise<string>((resolve, reject) => {
      const socket = new WebSocket(`ws://${TEST_HOST}:${port}/socket`);
      socket.on("message", (data: Buffer) => {
        resolve(data.toString());
        socket.close();
      });
      socket.on("error", reject);
    });

    assert.equal(message, "connected");
    assert.deepEqual(order, ["prefix", "handler", "monitor"]);
  });
}

describe("Synchronous HTTP request path", () => {
  beforeEach(async () => {
    listenerResult = undefined;
    server = http.createServer((request, response) => {
      listenerResult = requestListener(request, response, "http");
    });
    server.on("upgrade", (request, socket, head) => {
      void upgradeListener(request, socket, head, "ws");
    });
    port = await listen(server);
  });

  afterEach(async () => {
    for (const id of routeIds.splice(0)) {
      unregisterHandler(id);
    }
    await close(server);
  });

  synchronousOrderCases();
  priorityAndErrorCases();
  monitorAndDispatchCases();
  websocketCases();
});
