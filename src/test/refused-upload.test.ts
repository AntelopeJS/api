import sinon from "sinon";
import assert from "node:assert";
import { once } from "node:events";
import * as net from "node:net";
import {
  HandlerPriority,
  ReadBody,
  StreamBody,
} from "@antelopejs/interface-api";
import { Events } from "@antelopejs/interface-core/modules";

import { createConfiguredServer } from "../server-factory";
import {
  registerHandler,
  type RequestContext,
  type RouteCallback,
  unregisterHandler,
} from "../server";
import { isAddressInfo } from "../port-binding";

const TEST_HOST = "127.0.0.1";
const UPLOAD_LIMIT = 1024;
const CHUNK = "x".repeat(16 * 1024);
const CHUNKS = 16;
const ENCODED_CHUNK = `${CHUNK.length.toString(16)}\r\n${CHUNK}\r\n`;
const LAST_CHUNK = "0\r\n\r\n";
const SEND_INTERVAL_MS = 500;
/** Longer than the server waits for the rest of a body nobody reads. */
const SLOW_READ_MS = 5500;

async function openUpload(port: number, path: string): Promise<net.Socket> {
  const socket = net.connect(port, TEST_HOST);
  socket.setEncoding("latin1");
  await once(socket, "connect");
  socket.write(
    `POST ${path} HTTP/1.1\r\nHost: ${TEST_HOST}\r\nTransfer-Encoding: chunked\r\n\r\n`,
  );
  socket.write(ENCODED_CHUNK.repeat(CHUNKS));
  return socket;
}

/**
 * Sends a whole upload and, once `answerEnd` arrives, a GET on the same
 * connection, then calls `onAnswered`. Resolves with the status codes read
 * until the server closes.
 */
async function uploadThenGet(
  port: number,
  path: string,
  answerEnd: string,
  onAnswered: () => void = () => undefined,
): Promise<string[]> {
  const socket = await openUpload(port, path);
  socket.write(LAST_CHUNK);
  let answers = "";
  let isAnswered = false;
  socket.on("data", (data: string) => {
    answers += data;
    if (!isAnswered && answers.endsWith(answerEnd)) {
      isAnswered = true;
      socket.write(
        `GET /upload/next HTTP/1.1\r\nHost: ${TEST_HOST}\r\nConnection: close\r\n\r\n`,
      );
      onAnswered();
    }
  });
  await once(socket, "close");
  return [...answers.matchAll(/HTTP\/1\.1 (\d+)/g)].map(([, status]) => status);
}

/** Counts the bytes of a body, holding the first chunk until `released`. */
async function readSlowly(
  context: RequestContext,
  released: Promise<void>,
): Promise<number> {
  let length = 0;
  for await (const chunk of StreamBody(context)) {
    await released;
    length += chunk.length;
  }
  return length;
}

describe("The connection of an upload no handler reads to its end", () => {
  let server: net.Server;
  let port: number;
  let lateBody: Promise<number>;
  let clock: sinon.SinonFakeTimers;
  let releaseReader: () => void;
  const routes = {
    "/upload/refused": (context) =>
      ReadBody(context, UPLOAD_LIMIT).then(() => "read"),
    "/upload/early": (context) => {
      lateBody = readSlowly(
        context,
        new Promise((resolve) => {
          releaseReader = resolve;
        }),
      );
      return "accepted";
    },
    "/upload/next": () => "next",
  } satisfies Record<string, RouteCallback>;

  before(async () => {
    Events.ModulesStarted.emit();
    for (const [location, callback] of Object.entries(routes)) {
      registerHandler(
        location,
        { mode: "handler", location, priority: HandlerPriority.NORMAL },
        callback,
      );
    }
    server = createConfiguredServer({ protocol: "http" });
    server.listen(0, TEST_HOST);
    await once(server, "listening");
    const address = server.address();
    assert.ok(isAddressInfo(address));
    port = address.port;
  });

  beforeEach(() => {
    clock = sinon.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => clock.restore());

  after(async () => {
    Object.keys(routes).forEach(unregisterHandler);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("answers the next request once the refused upload has arrived", async () => {
    assert.deepEqual(
      await uploadThenGet(port, "/upload/refused", "Payload Too Large"),
      ["413", "200"],
    );
  });

  it("leaves the body to a handler that answers first and reads on", async () => {
    const statuses = await uploadThenGet(
      port,
      "/upload/early",
      "accepted",
      () => {
        clock.tick(SLOW_READ_MS);
        releaseReader();
      },
    );

    assert.deepEqual(statuses, ["200", "200"]);
    assert.equal(await lateBody, CHUNK.length * CHUNKS);
  });

  it("closes when a refused upload keeps arriving", async () => {
    const socket = await openUpload(port, "/upload/refused");
    socket.resume();
    socket.on("error", () => undefined);
    const start = clock.now;
    const sending = setInterval(() => {
      socket.write(ENCODED_CHUNK);
      clock.tick(SEND_INTERVAL_MS);
    });
    await new Promise((resolve) => socket.once("close", resolve));
    clearInterval(sending);

    assert.ok(clock.now - start < 10_000);
  });
});
