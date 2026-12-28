import assert from "node:assert";
import * as http from "node:http";
import { gunzipSync } from "node:zlib";
import { HTTPResult } from "@antelopejs/interface-api";

import {
  type RouteCallback,
  registerHandler,
  requestListener,
  unregisterHandler,
} from "../server";
import { isAddressInfo } from "../port-binding";
import { configure, getConfig } from "../module-config";

const HOST = "127.0.0.1";
const PATH = "/revalidation";
const GZIP = { "accept-encoding": "gzip" };
const ROWS = Array.from({ length: 200 }, (_, id) => ({ id, name: "Réglé" }));
const BODY = JSON.stringify(ROWS);

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

let server: http.Server;
let port: number;
const routeIds: string[] = [];

function register(
  callback: RouteCallback,
  method = "get",
  mode: "handler" | "prefix" | "monitor" = "handler",
): void {
  const id = `revalidation-${routeIds.length}`;
  routeIds.push(id);
  registerHandler(id, { mode, method, location: PATH }, callback);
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

async function readTag(headers?: http.OutgoingHttpHeaders): Promise<string> {
  const { etag } = (await request(headers)).headers;
  assert.match(etag ?? "", /^W\/"[\w-]{27}"$/);
  return etag ?? "";
}

function withHeader(name: string, value: string): HTTPResult {
  return HTTPResult.withHeaders(new HTTPResult(200, ROWS), { [name]: value });
}

function revalidatedCases(): void {
  it("answers 304 without a body to a client that holds the current body, gzip or not", async () => {
    register(() => new HTTPResult(200, ROWS));
    const tag = await readTag();
    assert.equal(await readTag(GZIP), tag);

    for (const held of [tag, `"other", ${tag}`]) {
      const answer = await request({ ...GZIP, "if-none-match": held });
      assert.equal(answer.status, 304);
      assert.equal(answer.body.length, 0);
      assert.equal(answer.headers.etag, tag);
      assert.equal(answer.headers.vary, "Accept-Encoding");
      assert.equal(answer.headers["content-encoding"], undefined);
      assert.equal(answer.headers["content-length"], undefined);
    }
  });

  it("sends the whole body once it changed, even by one character of the same length", async () => {
    let name = "a";
    register(() => new HTTPResult(200, { ROWS, name }));
    const tag = await readTag(GZIP);

    name = "b";
    const answer = await request({ ...GZIP, "if-none-match": tag });

    assert.equal(answer.status, 200);
    assert.notEqual(answer.headers.etag, tag);
    assert.deepEqual(JSON.parse(gunzipSync(answer.body).toString()), {
      ROWS,
      name,
    });
  });

  it("keeps the other headers on the 304, and shows the monitors the 200", async () => {
    const statuses: number[] = [];
    register(
      ({ response }) => {
        response.addHeader("Access-Control-Allow-Origin", "https://a.test");
        response.addHeader("Vary", "Origin");
      },
      "get",
      "prefix",
    );
    register(
      ({ response }) => {
        statuses.push(response.getStatus());
      },
      "get",
      "monitor",
    );
    register(({ rawResponse }) => {
      rawResponse.setHeader("Content-Length", Buffer.byteLength(BODY));
      return withHeader("Set-Cookie", "a=b");
    });
    const tag = await readTag();

    const { status, headers } = await request({ "if-none-match": tag });

    assert.equal(status, 304);
    assert.equal(headers["access-control-allow-origin"], "https://a.test");
    assert.equal(headers.vary, "Origin, Accept-Encoding");
    assert.deepEqual(headers["set-cookie"], ["a=b"]);
    assert.equal(headers["content-length"], undefined);
    assert.deepEqual(statuses, [200, 200]);
  });

  it("gives the 304 no Content-Type, which the 200 may not have sent", async () => {
    let isRaw = false;
    register(({ rawResponse }) => {
      if (!isRaw) {
        return withHeader("content-type", "text/html");
      }
      rawResponse.setHeader("Content-Type", "text/html");
      return new HTTPResult(200, ROWS);
    });
    const tag = await readTag();

    for (isRaw of [false, true]) {
      const { status, headers } = await request({ "if-none-match": tag });
      assert.equal(status, 304);
      assert.equal(headers["content-type"], undefined);
    }
  });

  it("answers each client on its own when they share one HTTPResult", async () => {
    const shared = new HTTPResult(200, ROWS);
    register(() => shared);
    const tag = await readTag();

    const [held, fresh] = await Promise.all([
      request({ "if-none-match": tag }),
      request(),
    ]);

    assert.equal(held.status, 304);
    assert.equal(fresh.status, 200);
    assert.equal(fresh.body.toString(), BODY);
    assert.equal(shared.getStatus(), 200);
  });

  it("answers HEAD as it answers GET", async () => {
    register(() => new HTTPResult(200, ROWS));
    const tag = await readTag();

    const fresh = await request({}, "HEAD");
    const held = await request({ "if-none-match": tag }, "HEAD");

    assert.equal(fresh.status, 200);
    assert.equal(fresh.headers.etag, tag);
    assert.equal(held.status, 304);
  });
}

function untaggedCases(): void {
  it("adds no tag to an answer it must not revalidate", async () => {
    let answer: RouteCallback = () => undefined;
    register((context) => answer(context), "any");
    const cases = {
      "no-store": () => withHeader("cache-control", "private, No-Store"),
      "status 501": () => new HTTPResult(501, ROWS),
      "status 206": () => new HTTPResult(206, ROWS),
      "1,024 bytes": () => new HTTPResult(200, "é".repeat(512)),
      stream: ({ response }) => {
        response.getWriteStream("application/json").end(BODY);
      },
      "own Transfer-Encoding": () => withHeader("Transfer-Encoding", "chunked"),
    } satisfies Record<string, RouteCallback>;

    for (const [name, callback] of Object.entries(cases)) {
      answer = callback;
      assert.equal((await request()).headers.etag, undefined, name);
    }
    answer = () => new HTTPResult(200, ROWS);
    assert.equal((await request({}, "POST")).headers.etag, undefined, "POST");
    answer = () => new HTTPResult(200, `${"é".repeat(512)}a`);
    assert.notEqual((await request()).headers.etag, undefined, "1,025 bytes");
  });

  it("leaves a handler's own ETag and its comparison to the handler", async () => {
    let isRaw = false;
    register(({ rawResponse }) => {
      if (!isRaw) {
        return withHeader("etag", '"own"');
      }
      rawResponse.setHeader("ETag", '"own"');
      return new HTTPResult(200, ROWS);
    });

    for (isRaw of [false, true]) {
      const answer = await request({ "if-none-match": '"own"' });
      assert.equal(answer.status, 200);
      assert.equal(answer.headers.etag, '"own"');
      assert.equal(answer.body.toString(), BODY);
    }
  });

  it("adds no tag once etag is off", async () => {
    const config = getConfig();
    register(() => new HTTPResult(200, ROWS));
    const tag = await readTag();
    configure({ ...config, etag: false });
    try {
      const answer = await request({ "if-none-match": tag });
      assert.equal(answer.status, 200);
      assert.equal(answer.headers.etag, undefined);
    } finally {
      configure(config);
    }
  });
}

describe("Revalidation", () => {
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

  revalidatedCases();
  untaggedCases();
});
