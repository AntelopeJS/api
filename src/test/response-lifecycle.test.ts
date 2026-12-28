import sinon from "sinon";
import assert from "node:assert";
import { once } from "node:events";
import * as http from "node:http";
import { pipeline, type Writable } from "node:stream";
import { Logging } from "@antelopejs/interface-core/logging";
import { HandlerPriority, HTTPResult } from "@antelopejs/interface-api";

import {
  type RouteCallback,
  registerHandler,
  requestListener,
  unregisterHandler,
} from "../server";
import { isAddressInfo } from "../port-binding";

const HOST = "127.0.0.1";
const ROUTE_ROOT = "/response-lifecycle";
const CHUNK_BYTES = 64 * 1024;
const STREAM_DELAY_MS = 20;
const registeredHandlers: string[] = [];

interface CapturedResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function register(
  mode: "prefix" | "postfix" | "handler" | "monitor",
  path: string,
  callback: RouteCallback,
) {
  const id = `${mode}-${path}-${registeredHandlers.length}`;
  registeredHandlers.push(id);
  registerHandler(
    id,
    {
      mode: mode,
      method: "get",
      location: path,
      priority: HandlerPriority.NORMAL,
    },
    callback,
  );
}

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, HOST, () => {
      const address = server.address();
      assert.ok(isAddressInfo(address));
      resolve(address.port);
    });
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

function request(port: number, path: string, method = "GET") {
  return new Promise<CapturedResponse>((resolve, reject) => {
    const req = http.request({ host: HOST, port, path, method }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString(),
        }),
      );
    });
    req.once("error", reject);
    req.end();
  });
}

let server: http.Server;

let port: number;

function headerCases(): void {
  it("reuses the matched route response without observing headers", async () => {
    const path = `${ROUTE_ROOT}/common`;
    let contextResponse: HTTPResult | undefined;
    let initialStatus = 0;
    let initialBody: unknown;
    const getHeaders = sinon.spy(HTTPResult.prototype, "getHeaders");
    register("handler", path, (context) => {
      contextResponse = context.response;
      initialStatus = context.response.getStatus();
      initialBody = context.response.getBody();
      return { ok: true };
    });

    try {
      const response = await request(port, path);
      assert.equal(response.status, 200);
      assert.equal(response.body, '{"ok":true}');
      assert.equal(initialStatus, 200);
      assert.equal(initialBody, "");
      assert.equal(contextResponse?.getStatus(), 200);
      assert.equal(contextResponse?.getBody(), '{"ok":true}');
      assert.equal(getHeaders.callCount, 0);
    } finally {
      getHeaders.restore();
    }
  });

  it("uses the published non-allocating header lookup", async () => {
    const path = `${ROUTE_ROOT}/peek-headers`;
    const getHeaders = sinon.spy(HTTPResult.prototype, "getHeaders");
    register("handler", path, () => new HTTPResult(203, "result"));

    try {
      const response = await request(port, path);
      assert.equal(response.status, 203);
      assert.equal(response.body, "result");
      assert.equal(getHeaders.callCount, 0);
    } finally {
      getHeaders.restore();
    }
  });

  it("adds the Vary of a prefix to the one of the result, in any case", async () => {
    const cases = [
      ["Vary", "Cookie", "Cookie, Origin"],
      ["vary", "Cookie", "Cookie, Origin"],
      ["Vary", "origin, Cookie", "origin, Cookie"],
      ["Vary", "*", "*"],
    ];
    for (const [index, [name, own, expected]] of cases.entries()) {
      const path = `${ROUTE_ROOT}/vary-${index}`;
      const body = { text: "x".repeat(2000) };
      register("prefix", path, ({ response }) =>
        response.addHeader("Vary", "Origin"),
      );
      register("handler", path, () =>
        HTTPResult.withHeaders(new HTTPResult(203, "small"), { [name]: own }),
      );
      register("handler", `${path}/large`, () =>
        HTTPResult.withHeaders(new HTTPResult(200, body), { [name]: own }),
      );

      assert.equal((await request(port, path)).headers.vary, expected);
      assert.equal(
        (await request(port, `${path}/large`)).headers.vary,
        own === "*" ? "*" : `${expected}, Accept-Encoding`,
      );
    }
  });

  it("preserves headers across prefix, handler, and postfix results", async () => {
    const path = `${ROUTE_ROOT}/headers`;
    register("prefix", path, ({ response }) =>
      response.addHeader("X-Prefix", "1"),
    );
    register("handler", path, ({ response }) => {
      response.addHeader("X-Handler", "2");
      return "handler";
    });
    register("postfix", path, () => {
      const response = new HTTPResult(202, "postfix");
      response.addHeader("X-Postfix", "3");
      return response;
    });

    const response = await request(port, path);
    assert.equal(response.status, 202);
    assert.equal(response.body, "postfix");
    assert.equal(response.headers["x-prefix"], "1");
    assert.equal(response.headers["x-handler"], "2");
    assert.equal(response.headers["x-postfix"], "3");
  });

  it("keeps the status and body of a returned HTTPResult", async () => {
    const path = `${ROUTE_ROOT}/result`;
    register("handler", path, () => new HTTPResult(201, { created: true }));

    const response = await request(port, path);
    assert.equal(response.status, 201);
    assert.equal(response.body, '{"created":true}');
    assert.equal(response.headers["content-type"], "application/json");
  });

  it("answers a returned falsy value as JSON and only undefined as empty", async () => {
    const returns = [0, false, null, undefined];
    const answers = [];
    for (const [index, value] of returns.entries()) {
      const path = `${ROUTE_ROOT}/falsy-${index}`;
      register("handler", path, () => value);
      const { status, headers, body } = await request(port, path);
      answers.push([status, headers["content-type"], body]);
    }

    assert.deepEqual(answers, [
      [200, "application/json", "0"],
      [200, "application/json", "false"],
      [200, "application/json", "null"],
      [200, "text/plain", ""],
    ]);
  });
}

function responseOutcomeCases(): void {
  it("creates the Not Found response only for a route miss", async () => {
    const path = `${ROUTE_ROOT}/missing`;
    let monitorStatus = 0;
    let monitorBody: unknown;
    register("monitor", path, ({ response }) => {
      monitorStatus = response.getStatus();
      monitorBody = response.getBody();
    });

    const response = await request(port, path);
    assert.equal(response.status, 404);
    assert.equal(response.body, "Not Found");
    assert.equal(monitorStatus, 404);
    assert.equal(monitorBody, "Not Found");
  });

  it("isolates monitor response snapshots", async () => {
    const path = `${ROUTE_ROOT}/monitor`;
    let snapshot: HTTPResult | undefined;
    register("handler", path, ({ response }) => {
      response.addHeader("X-Handler", "kept");
      return "body";
    });
    register("monitor", path, ({ response }) => {
      snapshot = response;
      response.setBody("changed");
      response.addHeader("X-Monitor", "isolated");
    });

    const response = await request(port, path);
    assert.equal(response.body, "body");
    assert.equal(response.headers["x-handler"], "kept");
    assert.equal(response.headers["x-monitor"], undefined);
    assert.equal(snapshot?.getBody(), "changed");
  });

  it("preserves headers while converting thrown errors", async () => {
    const path = `${ROUTE_ROOT}/error`;
    register("prefix", path, ({ response }) =>
      response.addHeader("X-Prefix", "kept"),
    );
    register("handler", path, () => {
      throw new Error("failure");
    });

    const response = await request(port, path);
    assert.equal(response.status, 500);
    assert.equal(response.body, "failure");
    assert.equal(response.headers["x-prefix"], "kept");
  });

  it("sends HEAD through HTTPResult without a response body", async () => {
    const path = `${ROUTE_ROOT}/head`;
    register("handler", path, () => "not sent");

    const response = await request(port, path, "HEAD");
    assert.equal(response.status, 200);
    assert.equal(response.body, "");
    assert.equal(response.headers["content-type"], "text/plain");
  });

  it("keeps stream status, headers, and body", async () => {
    const path = `${ROUTE_ROOT}/stream`;
    register("handler", path, ({ response }) => {
      response.addHeader("X-Stream", "kept");
      response.getWriteStream("text/event-stream", 206).end("event");
    });

    const response = await request(port, path);
    assert.equal(response.status, 206);
    assert.equal(response.body, "event");
    assert.equal(response.headers["content-type"], "text/event-stream");
    assert.equal(response.headers["x-stream"], "kept");
  });
}

function replacedStreamCases(): void {
  it("answers with the result a handler returns after it opened a stream", async () => {
    const path = `${ROUTE_ROOT}/refused-stream`;
    register("handler", path, ({ response }) => {
      const stream = response.getWriteStream("text/csv");
      setImmediate(() => stream.destroy(new Error("source failed")));
      return new HTTPResult(404, "No such export");
    });

    const { status, headers, body } = await request(port, path);
    assert.deepEqual([status, body], [404, "No such export"]);
    assert.equal(headers["content-type"], "text/plain");
    assert.equal((await request(port, path)).status, 404);
  });
}

/** Requests `path`, then drops the connection at the first body chunk. */
function dropAtFirstChunk(path: string): void {
  const req = http.get({ host: HOST, port, path, agent: false }, (res) =>
    res.once("data", () => req.destroy()),
  );
  req.on("error", () => undefined);
}

function droppedClientCases(): void {
  it("stops the producer of a stream whose client left, not only its pipe", async () => {
    const path = `${ROUTE_ROOT}/dropped-stream`;
    let hasCleanedUp = false;
    async function* rows() {
      try {
        for (;;) {
          yield Buffer.alloc(CHUNK_BYTES);
        }
      } finally {
        hasCleanedUp = true;
      }
    }

    await new Promise<void>((resolve) => {
      register("handler", path, ({ response }) => {
        pipeline(rows, response.getWriteStream(), () => resolve());
      });
      dropAtFirstChunk(path);
    });
    assert.equal(hasCleanedUp, true);
  });

  it("destroys a stream returned after its client left, and lets its handler write on", async () => {
    const path = `${ROUTE_ROOT}/dropped-before-answer`;
    const logged = sinon.spy(Logging, "Error");
    const body = new Promise<Writable>((resolve) => {
      register("handler", path, async ({ rawResponse, response }) => {
        const stream = response.getWriteStream("text/event-stream");
        const closed = once(rawResponse, "close");
        req.destroy();
        await closed;
        setImmediate(() => resolve(stream));
      });
    });
    const req = http.get({ host: HOST, port, path, agent: false });
    req.on("error", () => undefined);

    try {
      const stream = await body;
      assert.equal(stream.destroyed, true);
      stream.write("late event");
      stream.end();
      await new Promise(setImmediate);
      assert.equal(logged.callCount, 0);
    } finally {
      logged.restore();
    }
  });

  it("keeps the stream of a connected client when its request closes before or after the answer starts", async () => {
    const path = `${ROUTE_ROOT}/closed-request`;
    const streamPastRequest: RouteCallback = ({ rawRequest, response }) => {
      const stream = response.getWriteStream("text/event-stream");
      stream.write("first ");
      rawRequest.once("close", () =>
        setTimeout(() => stream.end("last"), STREAM_DELAY_MS),
      );
    };
    register("handler", `${path}/before`, async (context) => {
      streamPastRequest(context);
      context.rawRequest.resume();
      await once(context.rawRequest, "close");
    });
    register("handler", `${path}/after`, (context) => {
      streamPastRequest(context);
      setTimeout(() => context.rawRequest.resume(), STREAM_DELAY_MS);
    });

    const before = await request(port, `${path}/before`);
    const after = await request(port, `${path}/after`);
    assert.deepEqual([before.body, after.body], ["first last", "first last"]);
  });
}

describe("HTTP response lifecycle", () => {
  before(async () => {
    server = http.createServer(
      (req, res) => void requestListener(req, res, "http"),
    );
    port = await listen(server);
  });

  after(async () => {
    for (const id of registeredHandlers) {
      unregisterHandler(id);
    }
    await close(server);
  });

  headerCases();
  responseOutcomeCases();
  replacedStreamCases();
  droppedClientCases();
});
