import assert from "node:assert";
import type * as http from "node:http";
import * as net from "node:net";
import sinon from "sinon";
import { HandlerPriority, HTTPResult } from "@antelopejs/interface-api";
import { Events } from "@antelopejs/interface-core/modules";
import { Logging } from "@antelopejs/interface-core/logging";

import {
  registerHandler,
  type RouteCallback,
  unregisterHandler,
} from "../server";
import { createConfiguredServer } from "../server-factory";
import { isAddressInfo } from "../port-binding";

const TEST_HOST = "127.0.0.1";
const UNSENDABLE_LOCATION = "/next\u2028page";
const ROUTES: Array<
  [string, http.RequestOptions["method"], string, RouteCallback]
> = [];

function listen(server: net.Server): Promise<number> {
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

/** Sends `head` as the raw request head and reads until the server closes. */
function exchange(port: number, head: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, TEST_HOST);
    let answer = "";
    socket.setEncoding("latin1");
    socket.on("data", (chunk: string) => {
      answer += chunk;
    });
    socket.on("close", () => resolve(answer));
    socket.on("error", reject);
    socket.write(`${[...head, "Connection: close"].join("\r\n")}\r\n\r\n`);
  });
}

const UPGRADE_HEAD = [
  "Upgrade: websocket",
  "Connection: Upgrade",
  `Sec-WebSocket-Key: ${Buffer.from("the sample nonce").toString("base64")}`,
  "Sec-WebSocket-Version: 13",
];

/** Reads a streamed answer: the body received and whether it ended normally. */
function readStream(port: number, path: string): Promise<[string, boolean]> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, TEST_HOST);
    let answer = "";
    socket.setEncoding("latin1");
    socket.on("data", (chunk: string) => {
      answer += chunk;
    });
    socket.on("close", () =>
      resolve([
        answer.split("\r\n\r\n")[1] ?? "",
        answer.endsWith("0\r\n\r\n"),
      ]),
    );
    socket.on("error", reject);
    socket.write(`GET ${path} HTTP/1.1\r\nHost: ${TEST_HOST}\r\n\r\n`);
  });
}

function register(
  id: string,
  mode: "handler" | "prefix" | "websocket",
  location: string,
  callback: RouteCallback,
): void {
  registerHandler(
    id,
    { mode, method: "GET", location, priority: HandlerPriority.NORMAL },
    callback,
  );
  ROUTES.push([id, "GET", location, callback]);
}

function unsendable(status: number): HTTPResult {
  const result = new HTTPResult(status, "unsent");
  result.addHeader("Location", UNSENDABLE_LOCATION);
  return result;
}

function registerStreams(): void {
  register("request-failure-stream", "handler", "/failure/stream", () => {
    const result = new HTTPResult();
    const body = result.getWriteStream("text/plain");
    body.write("partial");
    setTimeout(() => body.destroy(new Error("source failed")), 20);
    return result;
  });
  register("request-failure-cut", "handler", "/failure/cut", () => {
    const result = new HTTPResult();
    const body = result.getWriteStream("text/plain");
    body.write("partial");
    setTimeout(() => body.destroy(), 20);
    return result;
  });
  register(
    "request-failure-cut-early",
    "handler",
    "/failure/cut-early",
    async () => {
      const result = new HTTPResult();
      result.getWriteStream("text/plain").destroy();
      await new Promise(setImmediate);
      return result;
    },
  );
}

describe("Requests the server cannot answer as asked", () => {
  let server: net.Server;
  let port: number;
  let logged: sinon.SinonStub;
  const unhandled: unknown[] = [];
  const record: NodeJS.UnhandledRejectionListener = (reason) => {
    unhandled.push(reason);
  };

  before(async () => {
    Events.ModulesStarted.emit();
    register("request-failure-ok", "handler", "/failure/ok", () => "ok");
    register("request-failure-header", "handler", "/failure/header", () =>
      unsendable(302),
    );
    registerStreams();
    register("request-failure-socket-prefix", "prefix", "/failure/socket", () =>
      unsendable(403),
    );
    register(
      "request-failure-socket",
      "websocket",
      "/failure/socket",
      () => undefined,
    );
    server = createConfiguredServer({ protocol: "http" });
    port = await listen(server);
    process.on("unhandledRejection", record);
  });

  beforeEach(() => {
    logged = sinon.stub(Logging, "Error");
  });

  afterEach(async () => {
    sinon.restore();
    await new Promise(setImmediate);
    assert.deepEqual(unhandled, []);
    const next = await fetch(`http://${TEST_HOST}:${port}/failure/ok`);
    assert.deepEqual([next.status, await next.text()], [200, "ok"]);
  });

  after(async () => {
    process.off("unhandledRejection", record);
    for (const [id] of ROUTES) {
      unregisterHandler(id);
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("answers 400 to a Host header that forms no URL", async () => {
    const answers = await Promise.all([
      exchange(port, ["GET /failure/ok HTTP/1.1", "Host: a b"]),
      exchange(port, [
        "GET /failure/socket HTTP/1.1",
        "Host: a b",
        ...UPGRADE_HEAD,
      ]),
    ]);

    assert.deepEqual(
      answers.map((answer) => answer.split("\r\n")[0]),
      ["HTTP/1.1 400 Bad Request", "HTTP/1.1 400 Bad Request"],
    );
  });

  it("answers a request that offers another protocol as if it offered none", async () => {
    const answer = await exchange(port, [
      "GET /failure/ok HTTP/1.1",
      `Host: ${TEST_HOST}`,
      "Upgrade: h2c",
      "Connection: Upgrade, HTTP2-Settings",
      "HTTP2-Settings: AAMAAABkAAQAAP__",
    ]);

    assert.match(answer, /^HTTP\/1\.1 200 OK\r\n/);
    assert.ok(answer.endsWith("\r\n\r\nok"));
  });

  it("keeps a leading // in the target on the request host, not as an authority", async () => {
    const answer = await exchange(port, [
      "GET //example.test/failure/ok HTTP/1.1",
      `Host: ${TEST_HOST}`,
    ]);

    assert.match(answer, /^HTTP\/1\.1 404 /);
  });

  it("answers a plain 500 without the headers it could not send", async () => {
    const answer = await exchange(port, [
      "GET /failure/header HTTP/1.1",
      `Host: ${TEST_HOST}`,
    ]);

    assert.match(answer, /^HTTP\/1\.1 500 Internal Server Error\r\n/);
    assert.doesNotMatch(answer, /location/i);
    assert.ok(answer.endsWith("\r\n\r\nInternal Server Error"));
    assert.equal(logged.callCount, 1);
    assert.ok(!String(logged.firstCall.args[0]).includes("next"));
  });

  it("refuses an upgrade with a plain 500 when its refusal cannot be sent", async () => {
    const answer = await exchange(port, [
      "GET /failure/socket HTTP/1.1",
      `Host: ${TEST_HOST}`,
      ...UPGRADE_HEAD,
    ]);

    assert.match(answer, /^HTTP\/1\.1 500 Internal Server Error\r\n/);
    assert.doesNotMatch(answer, /location/i);
    assert.equal(logged.callCount, 1);
  });

  it("closes the connection when a stream body fails after its headers", async () => {
    const [body, ended] = await readStream(port, "/failure/stream");

    assert.match(body, /partial/);
    assert.equal(ended, false);
    assert.equal(logged.callCount, 1);
  });

  it("closes the connection when a stream body is destroyed before its end", async () => {
    for (const path of ["/failure/cut", "/failure/cut-early"]) {
      logged.resetHistory();
      const [, ended] = await readStream(port, path);

      assert.equal(ended, false, path);
      assert.equal(logged.callCount, 1, path);
    }
  });
});
