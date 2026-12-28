import assert from "node:assert";
import * as net from "node:net";
import * as tls from "node:tls";
import { once } from "node:events";
import { Duplex } from "node:stream";
import { text } from "node:stream/consumers";
import { readFile } from "node:fs/promises";

import { drain, stop } from "../index";
import {
  type CapturedResponse,
  LONG_GRACE_PERIOD_MS,
  LONG_RESPONSE_MS,
  ROUTE_ROOT,
  SLOW_RESPONSE_BODY,
  SLOW_RESPONSE_MS,
  SUCCESS_STATUS,
  TEST_HOST,
  delay,
  holdTimeouts,
  register,
  registerSlowRoute,
  request,
  restoreServerAfterEach,
  serve,
} from "./connection-fixture";

const DRAIN_PORT = 25520;
const DRAIN_THEN_STOP_PORT = 25530;
const DRAIN_DEFAULT_GRACE_PORT = 25540;
const DRAIN_INVALID_GRACE_PORT = 25550;
const DRAIN_SHORT_GRACE_PORT = 25560;
const DEPENDENT_PATH = `${ROUTE_ROOT}/dependent`;
const DRAIN_THEN_STOP_PATH = `${ROUTE_ROOT}/drain-then-stop`;
const DRAIN_DEFAULT_GRACE_PATH = `${ROUTE_ROOT}/drain-default-grace`;
const DRAIN_INVALID_GRACE_PATH = `${ROUTE_ROOT}/drain-invalid-grace`;
const DRAIN_SHORT_GRACE_PATH = `${ROUTE_ROOT}/drain-short-grace`;
const SHORT_GRACE_PERIOD_MS = 100;
const DRAINED_RESPONSE_MS = 2000;
const SILENT_PORT = 25600;
const SILENT_TLS_PORT = 25610;
const HALF_HEADERS_PORT = 25620;
const HALF_RECORD_PORT = 25630;
const UNREAD_REQUEST_PORT = 25640;
const NEW_CLIENT_PORT = 25650;
const PROMPT_PATH = `${ROUTE_ROOT}/prompt`;
const PROMPT_REQUEST = `GET ${PROMPT_PATH} HTTP/1.1\r\nHost: ${TEST_HOST}\r\n\r\n`;
const HALF_OF_REQUEST = PROMPT_REQUEST.length / 2;
const OK_STATUS_LINE = /^HTTP\/1\.1 200 OK/;
const SETTLE_MS = 50;
const PRESHARED_KEY = Buffer.from("drain-connections");
const TLS_CIPHERS = "PSK-AES128-GCM-SHA256";

/**
 * Registers a route that answers after `durationMs` unless the module it
 * depends on stopped meanwhile, as a handler calling a database module
 * does. `received` resolves once a request is handled.
 */
function registerDependentRoute(path: string, durationMs: number) {
  let dependencyStopped = false;
  let markReceived: () => void = () => undefined;
  const received = new Promise<void>((resolve) => {
    markReceived = resolve;
  });
  register("handler", path, async () => {
    markReceived();
    await delay(durationMs);
    if (dependencyStopped) {
      throw new Error("the dependency stopped under the request");
    }
    return SLOW_RESPONSE_BODY;
  });
  return {
    received,
    stopDependency: () => {
      dependencyStopped = true;
    },
  };
}

/**
 * Serves a route answering after `durationMs`, sends it a request and
 * drains once the request is handled, on a clock that then reaches the
 * answer. Resolves, after the drain, with the pending response.
 */
async function drainDuringRequest(
  port: number,
  path: string,
  durationMs: number,
  shutdownGracePeriodMs?: number,
): Promise<{ response: Promise<CapturedResponse> }> {
  const received = registerSlowRoute(path, durationMs);
  await serve(port, shutdownGracePeriodMs);
  const clock = holdTimeouts();
  const response = request(port, path);
  response.catch(() => undefined);
  await received;

  const draining = drain();
  await clock.tickAsync(durationMs);
  await draining;

  return { response };
}

/** Opens a connection the server has accepted and sends nothing on it. */
async function connect(port: number): Promise<net.Socket> {
  const socket = net.connect(port, TEST_HOST);
  await once(socket, "connect");
  await delay(SETTLE_MS);
  return socket;
}

/** Runs a TLS handshake over `transport` and sends nothing after it. */
async function secure(transport: Duplex): Promise<tls.TLSSocket> {
  const socket = tls.connect({
    socket: transport,
    ciphers: TLS_CIPHERS,
    maxVersion: "TLSv1.2",
    pskCallback: () => ({ psk: PRESHARED_KEY, identity: "client" }),
    checkServerIdentity: () => undefined,
  });
  await once(socket, "secureConnect");
  await delay(SETTLE_MS);
  return socket;
}

function serveTls(port: number): Promise<void> {
  return serve(port, LONG_GRACE_PERIOD_MS, {
    ciphers: TLS_CIPHERS,
    pskCallback: () => PRESHARED_KEY,
  });
}

/**
 * Wraps `socket` so that a test can hold back the end of what is written
 * to it: once `holdHalf` is called, each write sends its first half and
 * leaves the rest to `release`.
 */
function holdableTransport(socket: net.Socket) {
  const held: Buffer[] = [];
  let holding = false;
  const transport = new Duplex({
    read: () => undefined,
    write: (chunk: Buffer, _encoding, done) => {
      const sent = holding ? chunk.length / 2 : chunk.length;
      socket.write(chunk.subarray(0, sent));
      held.push(chunk.subarray(sent));
      done();
    },
  });
  socket.on("data", (chunk: Buffer) => transport.push(chunk));
  socket.once("end", () => transport.push(null));
  return {
    transport,
    holdHalf: () => {
      holding = true;
    },
    release: () => socket.write(Buffer.concat(held)),
  };
}

/** Drains on a clock that runs `SETTLE_MS` ahead at each turn. */
async function measureDrain(): Promise<number> {
  const clock = holdTimeouts();
  const startedAt = clock.now;
  const ticking = setInterval(() => clock.tick(SETTLE_MS));
  await drain();
  clearInterval(ticking);
  return clock.now - startedAt;
}

function assertDrainedEarly(drainDuration: number): void {
  assert.ok(
    drainDuration < LONG_GRACE_PERIOD_MS / 2,
    `Drain took ${drainDuration} ms with a silent connection`,
  );
}

describe("Draining with a connection that has sent no request", () => {
  restoreServerAfterEach();

  before(() => {
    register("handler", PROMPT_PATH, () => SLOW_RESPONSE_BODY);
  });

  it("ends a connection that never sent a byte before the grace period does", async () => {
    await serve(SILENT_PORT, LONG_GRACE_PERIOD_MS);
    const socket = await connect(SILENT_PORT);
    const received = text(socket);

    assertDrainedEarly(await measureDrain());

    assert.equal(await received, "");
  });

  it("ends a TLS connection that sent nothing after its handshake before the grace period does", async () => {
    await serveTls(SILENT_TLS_PORT);
    const socket = await secure(await connect(SILENT_TLS_PORT));
    const received = text(socket);

    assertDrainedEarly(await measureDrain());

    assert.equal(await received, "");
  });

  it("answers a request whose headers were half sent when the drain began", async () => {
    await serve(HALF_HEADERS_PORT, LONG_GRACE_PERIOD_MS);
    const socket = await connect(HALF_HEADERS_PORT);
    const received = text(socket);
    socket.write(PROMPT_REQUEST.slice(0, HALF_OF_REQUEST));
    await delay(SETTLE_MS);

    const draining = drain();
    await delay(SETTLE_MS);
    socket.write(PROMPT_REQUEST.slice(HALF_OF_REQUEST));

    assert.match(await received, OK_STATUS_LINE);
    await draining;
  });

  it("answers a request whose TLS record was half sent when the drain began", async () => {
    await serveTls(HALF_RECORD_PORT);
    const link = holdableTransport(await connect(HALF_RECORD_PORT));
    const socket = await secure(link.transport);
    const received = text(socket);
    link.holdHalf();
    socket.write(PROMPT_REQUEST);
    await delay(SETTLE_MS);

    const draining = drain();
    await delay(SETTLE_MS);
    link.release();

    assert.match(await received, OK_STATUS_LINE);
    await draining;
  });

  it("answers the first request of a client that connected just before the drain", async () => {
    await serve(NEW_CLIENT_PORT, LONG_GRACE_PERIOD_MS);
    const socket = await connect(NEW_CLIENT_PORT);
    const received = text(socket);

    const draining = drain();
    await delay(SETTLE_MS);
    socket.write(PROMPT_REQUEST);

    assert.match(await received, OK_STATUS_LINE);
    await draining;
  });

  it("answers a request that arrived but was not read yet when the drain began", async () => {
    await serve(UNREAD_REQUEST_PORT, LONG_GRACE_PERIOD_MS);
    const socket = await connect(UNREAD_REQUEST_PORT);
    const received = text(socket);
    await readFile(__filename);
    socket.write(PROMPT_REQUEST);

    await drain();

    assert.match(await received, OK_STATUS_LINE);
  });
});

describe("Draining at shutdown", () => {
  restoreServerAfterEach();

  it("answers a request in flight before a module it depends on stops after the drain", async () => {
    const route = registerDependentRoute(DEPENDENT_PATH, SLOW_RESPONSE_MS);
    await serve(DRAIN_PORT);
    const response = request(DRAIN_PORT, DEPENDENT_PATH);
    await route.received;

    await drain();
    route.stopDependency();

    assert.deepEqual(await response, {
      status: SUCCESS_STATUS,
      body: SLOW_RESPONSE_BODY,
    });
  });

  it("makes a stop that arrives during the drain wait for the request in flight", async () => {
    const route = registerDependentRoute(
      DRAIN_THEN_STOP_PATH,
      LONG_RESPONSE_MS,
    );
    await serve(DRAIN_THEN_STOP_PORT, LONG_GRACE_PERIOD_MS);
    const clock = holdTimeouts();
    const response = request(DRAIN_THEN_STOP_PORT, DRAIN_THEN_STOP_PATH);
    await route.received;

    const draining = drain();
    const stopping = stop().then(route.stopDependency);
    await clock.tickAsync(LONG_RESPONSE_MS);

    assert.equal((await response).status, SUCCESS_STATUS);
    await Promise.all([draining, stopping]);
  });

  it("answers a 2 s request in flight without shutdownGracePeriodMs", async () => {
    const { response } = await drainDuringRequest(
      DRAIN_DEFAULT_GRACE_PORT,
      DRAIN_DEFAULT_GRACE_PATH,
      DRAINED_RESPONSE_MS,
    );

    assert.deepEqual(await response, {
      status: SUCCESS_STATUS,
      body: SLOW_RESPONSE_BODY,
    });
  });

  it("answers a 2 s request in flight when shutdownGracePeriodMs is not a number", async () => {
    const { response } = await drainDuringRequest(
      DRAIN_INVALID_GRACE_PORT,
      DRAIN_INVALID_GRACE_PATH,
      DRAINED_RESPONSE_MS,
      Number.NaN,
    );

    assert.equal((await response).status, SUCCESS_STATUS);
  });

  it("cuts a request longer than a configured shutdownGracePeriodMs", async () => {
    const { response } = await drainDuringRequest(
      DRAIN_SHORT_GRACE_PORT,
      DRAIN_SHORT_GRACE_PATH,
      LONG_RESPONSE_MS,
      SHORT_GRACE_PERIOD_MS,
    );

    await assert.rejects(response);
  });
});
