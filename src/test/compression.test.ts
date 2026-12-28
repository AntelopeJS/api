import sinon from "sinon";
import assert from "node:assert";
import * as http from "node:http";
import { pbkdf2 } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { HTTPResult } from "@antelopejs/interface-api";
import { Logging } from "@antelopejs/interface-core/logging";

import {
  type RouteCallback,
  registerHandler,
  requestListener,
  unregisterHandler,
} from "../server";
import { isAddressInfo } from "../port-binding";
import { configure, getConfig } from "../module-config";

const HOST = "127.0.0.1";
const PATH = "/compression";
const TAG = '"v1"';
const GZIP = { "accept-encoding": "gzip, deflate, br" };
const TEXTS = Object.fromEntries(
  Array.from({ length: 200 }, (_, index) => [`key.${index}`, `Réglé ${index}`]),
);
const JSON_BODY = JSON.stringify(TEXTS);
const JSON_BYTES = String(Buffer.byteLength(JSON_BODY));
/** The least time the server waits before it finds the thread pool stalled. */
const STALL_MS = 25;
/** About half a second of work. */
const HASH_ITERATIONS = 1_000_000;
const SCRIPT_TYPE = "application/javascript; charset=utf-8";
const SCRIPT = `window.texts=${JSON_BODY};`;

/** Keeps every thread of the pool on password hashes, and counts the ones that ended. */
function occupyThreadPool() {
  const count = 2 * Number(process.env.UV_THREADPOOL_SIZE ?? 4);
  const hashes = { ended: 0, all: Promise.resolve<unknown>(undefined) };
  hashes.all = Promise.all(
    Array.from(
      { length: count },
      () =>
        new Promise<void>((resolve, reject) => {
          pbkdf2("password", "salt", HASH_ITERATIONS, 64, "sha512", (error) => {
            hashes.ended += 1;
            if (error) {
              reject(error);
              return;
            }
            resolve();
          });
        }),
    ),
  );
  return hashes;
}

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

let server: http.Server;
let port: number;
const routeIds: string[] = [];

function register(callback: RouteCallback, mode: "handler" | "prefix"): void {
  const id = `compression-${routeIds.length}`;
  routeIds.push(id);
  registerHandler(id, { mode, method: "get", location: PATH }, callback);
}

function serve(callback: RouteCallback): void {
  register(callback, "handler");
}

function request(
  headers: http.OutgoingHttpHeaders = {},
  method = "GET",
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const options = { host: HOST, port, path: PATH, method, headers };
    const req = http.request(options, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks),
        }),
      );
    });
    req.once("error", reject);
    req.end();
  });
}

function framing({ headers }: Answer) {
  return {
    encoding: headers["content-encoding"],
    vary: headers.vary,
    length: headers["content-length"],
    etag: headers.etag,
  };
}

function jsonResult(status = 200, body = JSON_BODY): HTTPResult {
  return new HTTPResult(status, body, "application/json");
}

function taggedJson(): HTTPResult {
  const result = jsonResult();
  result.addHeader("ETag", TAG);
  result.addHeader("vary", "Origin");
  return result;
}

function compressedCases(): void {
  it("sends JSON over 1 KB with gzip to a client that accepts it, and as it is to one that does not", async () => {
    serve(taggedJson);

    const compressed = await request(GZIP);
    const plain = await request();

    assert.equal(gunzipSync(compressed.body).toString(), JSON_BODY);
    assert.equal(compressed.headers["content-type"], "application/json");
    assert.deepEqual(framing(compressed), {
      encoding: "gzip",
      vary: "Origin, Accept-Encoding",
      length: String(compressed.body.length),
      etag: `W/${TAG}`,
    });
    assert.equal(plain.body.toString(), JSON_BODY);
    assert.deepEqual(framing(plain), {
      encoding: undefined,
      vary: "Origin, Accept-Encoding",
      length: JSON_BYTES,
      etag: TAG,
    });
  });

  it("compresses a script its handler wrote and ended on the write stream, whatever its size", async () => {
    const large = SCRIPT.repeat(50);
    for (const script of [SCRIPT, large]) {
      serve(({ response }) => {
        response.getWriteStream(SCRIPT_TYPE).end(script);
      });

      const compressed = await request(GZIP);
      const plain = await request();

      assert.equal(compressed.headers["content-encoding"], "gzip");
      assert.equal(compressed.headers["content-type"], SCRIPT_TYPE);
      assert.equal(gunzipSync(compressed.body).toString(), script);
      assert.equal(plain.headers["content-encoding"], undefined);
      assert.equal(plain.headers.vary, "Accept-Encoding");
      assert.equal(plain.body.toString(), script);
      unregisterHandler(routeIds.pop() ?? "");
    }
  });

  it("replaces the Content-Length a handler set for the plain body", async () => {
    serve(({ rawResponse }) => {
      rawResponse.setHeader("Content-Length", JSON_BYTES);
      const result = jsonResult();
      result.addHeader("content-length", JSON_BYTES);
      return result;
    });

    const compressed = await request(GZIP);
    const plain = await request();

    assert.equal(gunzipSync(compressed.body).toString(), JSON_BODY);
    assert.equal(plain.headers["content-length"], JSON_BYTES);
  });

  it("answers before the password hashes that hold the thread pool end, and as usual after them", async () => {
    const large = SCRIPT.repeat(50);
    serve(() => new HTTPResult(200, large, SCRIPT_TYPE));
    const hashes = occupyThreadPool();

    const answers = [await request(GZIP)];
    const durations: number[] = [];
    for (let index = 0; index < 3; index += 1) {
      const startedAt = performance.now();
      answers.push(await request(GZIP));
      durations.push(performance.now() - startedAt);
    }
    const endedBefore = hashes.ended;
    await hashes.all;
    answers.push(await request(GZIP));

    assert.equal(endedBefore, 0);
    assert.ok(
      Math.min(...durations) < STALL_MS,
      `Each answer waited for the pool again: ${durations.join(", ")} ms`,
    );
    for (const { headers, body } of answers) {
      assert.equal(headers["content-encoding"], "gzip");
      assert.equal(gunzipSync(body).toString(), large);
    }
  });

  it("keeps the headers of each request apart when they share one HTTPResult", async () => {
    const shared = jsonResult();
    register(({ rawRequest, response }) => {
      response.addHeader("X-Client", String(rawRequest.headers["x-client"]));
    }, "prefix");
    serve(() => shared);

    const clients = ["a", "b", "c", "d"];
    const answers = await Promise.all(
      clients.map((client) => request({ ...GZIP, "x-client": client })),
    );

    assert.deepEqual(
      answers.map(({ headers }) => headers["x-client"]),
      clients,
    );
  });
}

function negotiationCases(): void {
  it("follows the weights of Accept-Encoding", async () => {
    serve(() => jsonResult());
    const encodings: Record<string, string | undefined> = {};
    for (const accepted of [
      "GZIP;q=0.5",
      "*",
      "br, *;q=0.1",
      "gzip;q=0",
      "gzip; q=0.0, *",
      "*;q=0",
      "br, deflate",
      "",
    ]) {
      const { headers } = await request({ "accept-encoding": accepted });
      encodings[accepted] = headers["content-encoding"];
    }

    assert.deepEqual(encodings, {
      "GZIP;q=0.5": "gzip",
      "*": "gzip",
      "br, *;q=0.1": "gzip",
      "gzip;q=0": undefined,
      "gzip; q=0.0, *": undefined,
      "*;q=0": undefined,
      "br, deflate": undefined,
      "": undefined,
    });
  });

  it("compresses a body from 1025 bytes on", async () => {
    let body = `"${"é".repeat(511)}"`;
    serve(() => jsonResult(200, body));

    const atLimit = await request(GZIP);
    body = `"${"é".repeat(511)}a"`;
    const overLimit = await request(GZIP);

    assert.deepEqual(framing(atLimit), {
      encoding: undefined,
      vary: undefined,
      length: "1024",
      etag: undefined,
    });
    assert.equal(overLimit.headers["content-encoding"], "gzip");
  });

  it("compresses JSON and script types only", async () => {
    let type = "";
    serve(() => new HTTPResult(200, JSON_BODY, type));
    const compressed: string[] = [];
    for (type of [
      "application/json; charset=utf-8",
      "application/problem+json",
      "text/javascript",
      "text/plain",
      "image/png",
      "application/jsonml",
      "text/event-stream",
    ]) {
      const { headers } = await request(GZIP);
      if (headers["content-encoding"]) {
        compressed.push(type);
      }
    }

    assert.deepEqual(compressed, [
      "application/json; charset=utf-8",
      "application/problem+json",
      "text/javascript",
    ]);
  });

  it("compresses nothing and adds no header once compression is off", async () => {
    const config = getConfig();
    configure({ ...config, compression: false });
    try {
      serve(taggedJson);
      const answer = await request(GZIP);
      assert.equal(answer.body.toString(), JSON_BODY);
      assert.deepEqual(framing(answer), {
        encoding: undefined,
        vary: "Origin",
        length: JSON_BYTES,
        etag: TAG,
      });
    } finally {
      configure(config);
    }
  });
}

function untouchedCases(): void {
  it("leaves a stream its handler is still writing as it is", async () => {
    serve(({ response }) => {
      const stream = response.getWriteStream("application/json");
      stream.write(JSON_BODY);
      setTimeout(() => stream.end(" "), 20);
    });

    const answer = await request(GZIP);

    assert.equal(answer.body.toString(), `${JSON_BODY} `);
    assert.equal(answer.headers["transfer-encoding"], "chunked");
    assert.equal(answer.headers["content-encoding"], undefined);
    assert.equal(answer.headers.vary, undefined);
  });

  it("leaves server-sent events as they are, ended or not", async () => {
    const events = `data: ${JSON_BODY}\n\n`;
    let delay = 0;
    serve(({ response }) => {
      const stream = response.getWriteStream("text/event-stream");
      if (delay === 0) {
        stream.end(events);
        return;
      }
      stream.write(events);
      setTimeout(() => stream.end(), delay);
    });

    for (delay of [0, 20]) {
      const answer = await request(GZIP);
      assert.equal(answer.body.toString(), events);
      assert.equal(answer.headers["content-encoding"], undefined);
      assert.equal(answer.headers.vary, undefined);
    }
  });

  it("leaves an answer that already has a Content-Encoding as it is", async () => {
    let own = true;
    serve(({ rawResponse }) => {
      const result = taggedJson();
      if (own) {
        result.addHeader("content-encoding", "br");
      } else {
        rawResponse.setHeader("Content-Encoding", "br");
      }
      return result;
    });

    for (own of [true, false]) {
      const answer = await request(GZIP);
      assert.equal(answer.body.toString(), JSON_BODY);
      assert.deepEqual(framing(answer), {
        encoding: "br",
        vary: "Origin",
        length: JSON_BYTES,
        etag: TAG,
      });
    }
  });

  it("leaves an answer that sets its own Transfer-Encoding as it is", async () => {
    serve(() => {
      const result = jsonResult();
      result.addHeader("Transfer-Encoding", "chunked");
      return result;
    });

    const answer = await request(GZIP);

    assert.equal(answer.body.toString(), JSON_BODY);
    assert.equal(answer.headers["content-encoding"], undefined);
  });

  it("leaves a 500 as it is, with its body in the error log", async () => {
    const logError = sinon.stub(Logging, "Error");
    serve(() => jsonResult(500));

    try {
      const answer = await request(GZIP);
      assert.equal(answer.headers["content-encoding"], undefined);
      assert.equal(answer.body.toString(), JSON_BODY);
      assert.match(String(logError.firstCall.args[0]), /^HTTP 500 .*key\.0/);
    } finally {
      logError.restore();
    }
  });

  it("leaves a 206 as it is, whose Content-Range counts plain bytes", async () => {
    serve(() => jsonResult(206));

    const answer = await request(GZIP);

    assert.equal(answer.headers["content-encoding"], undefined);
    assert.equal(answer.body.toString(), JSON_BODY);
  });
}

function bodilessCases(): void {
  it("answers HEAD with the headers of the compressed GET, and no plain length", async () => {
    serve(({ rawResponse }) => {
      rawResponse.setHeader("Content-Length", JSON_BYTES);
      const result = taggedJson();
      result.addHeader("Content-Length", JSON_BYTES);
      return result;
    });

    const compressed = await request(GZIP, "HEAD");
    const plain = await request({}, "HEAD");

    assert.equal(compressed.status, 200);
    assert.equal(compressed.body.length, 0);
    assert.deepEqual(framing(compressed), {
      encoding: "gzip",
      vary: "Origin, Accept-Encoding",
      length: undefined,
      etag: `W/${TAG}`,
    });
    assert.deepEqual(framing(plain), {
      encoding: undefined,
      vary: "Origin, Accept-Encoding",
      length: JSON_BYTES,
      etag: TAG,
    });
  });

  it("answers 204 without a body, a length or an encoding", async () => {
    serve(() => jsonResult(204));

    const answer = await request(GZIP);

    assert.equal(answer.status, 204);
    assert.equal(answer.body.length, 0);
    assert.deepEqual(framing(answer), {
      encoding: undefined,
      vary: undefined,
      length: undefined,
      etag: undefined,
    });
  });

  it("answers 304 with the tag the client holds and the Vary of the 200", async () => {
    serve(() => {
      const result = new HTTPResult(304);
      result.addHeader("ETag", TAG);
      return result;
    });

    for (const held of [TAG, `W/${TAG}`]) {
      const answer = await request({ ...GZIP, "if-none-match": held });
      assert.equal(answer.status, 304);
      assert.equal(answer.body.length, 0);
      assert.deepEqual(framing(answer), {
        encoding: undefined,
        vary: "Accept-Encoding",
        length: undefined,
        etag: held,
      });
    }
  });
}

describe("Response compression", () => {
  before(async () => {
    server = http.createServer(
      (req, res) => void requestListener(req, res, "http"),
    );
    await new Promise<void>((resolve) => server.listen(0, HOST, resolve));
    const address = server.address();
    assert.ok(isAddressInfo(address));
    port = address.port;
  });

  afterEach(() => {
    routeIds.splice(0).forEach(unregisterHandler);
  });

  after(() => new Promise((resolve) => server.close(resolve)));

  compressedCases();
  negotiationCases();
  untouchedCases();
  bodilessCases();
});
