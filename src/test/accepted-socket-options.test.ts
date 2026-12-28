import sinon from "sinon";
import * as net from "node:net";
import * as tls from "node:tls";
import assert from "node:assert";
import { once } from "node:events";
import { HandlerPriority } from "@antelopejs/interface-api";

import { registerHandler, unregisterHandler } from "../server";
import type { HTTPConfig } from "../server-config";
import {
  configure,
  getListeningEndpoints,
  listenServers,
  start,
} from "../index";
import { TLS_CLIENT_OPTIONS, TLS_SERVER_OPTIONS } from "./connection-fixture";
import { restoreServersAfterEach, stubRuntime } from "./listen-fixture";

const TEST_HOST = "127.0.0.1";
const RANDOM_PORT = 0;
const ROUTE_ID = "accepted-socket-options";
const ROUTE_PATH = "/accepted-socket-options";
const REQUEST = `GET ${ROUTE_PATH} HTTP/1.1\r\nHost: ${TEST_HOST}\r\nConnection: close\r\n\r\n`;
const KEEP_ALIVE_REQUEST = `GET ${ROUTE_PATH} HTTP/1.1\r\nHost: ${TEST_HOST}\r\n\r\n`;
const KEEP_ALIVE_DELAY_S = 42;
const HIGH_WATER_MARK = 12345;
const BURST_SIZE = 1000;
/** A client whose connection the system dropped tries again after 1 s. */
const BURST_DEADLINE_MS = 900;

type SocketOptions = Pick<
  HTTPConfig,
  | "highWaterMark"
  | "keepAlive"
  | "keepAliveInitialDelay"
  | "keepAliveTimeout"
  | "noDelay"
>;

async function serveWith(
  options: SocketOptions,
  tlsOptions?: tls.TlsOptions,
): Promise<number> {
  const server = { host: TEST_HOST, port: RANDOM_PORT, ...options };
  stubRuntime(false);
  configure({
    autoListen: false,
    servers: [
      tlsOptions
        ? { protocol: "https", ...server, ...tlsOptions }
        : { protocol: "http", ...server },
    ],
  });
  start();
  await listenServers();
  return getListeningEndpoints()[0].port;
}

async function connect(port: number): Promise<net.Socket> {
  const socket = net.connect(port, TEST_HOST);
  await once(socket, "connect");
  return socket;
}

interface TcpHandle {
  setNoDelay: (enable: boolean) => number;
  setKeepAlive: (enable: boolean, initialDelayS: number) => number;
}

function isTcpHandle(value: unknown): value is TcpHandle {
  return (
    value instanceof Object &&
    "setNoDelay" in value &&
    typeof value.setNoDelay === "function" &&
    "setKeepAlive" in value &&
    typeof value.setKeepAlive === "function"
  );
}

/** The native methods every TCP socket of the process shares. */
async function sharedTcpHandle(port: number): Promise<TcpHandle> {
  const socket = await connect(port);
  assert.ok("_handle" in socket);
  const shared: unknown = Object.getPrototypeOf(socket._handle);
  socket.destroy();
  assert.ok(isTcpHandle(shared));
  return shared;
}

/**
 * Sends one request and returns the options the server set on the socket
 * it accepted. No Node API reads TCP_NODELAY or SO_KEEPALIVE back, so this
 * watches the calls Node makes on the native handle; the client sets no
 * option on its own.
 */
async function acceptRequest(port: number) {
  const handle = await sharedTcpHandle(port);
  const setNoDelay = sinon.spy(handle, "setNoDelay");
  const setKeepAlive = sinon.spy(handle, "setKeepAlive");

  const client = await connect(port);
  client.resume();
  client.write(REQUEST);
  await once(client, "close");

  return { noDelay: setNoDelay.args, keepAlive: setKeepAlive.args };
}

/** Sends one request on `client` and returns the `Keep-Alive` header it gets. */
async function readKeepAlive(client: net.Socket): Promise<string | undefined> {
  client.write(KEEP_ALIVE_REQUEST);
  const response = String(await once(client, "data"));
  client.destroy();
  return /^Keep-Alive: (.*)$/m.exec(response)?.[1];
}

async function readKeepAliveOverHttp(options: SocketOptions) {
  return readKeepAlive(await connect(await serveWith(options)));
}

async function readKeepAliveOverHttps(options: SocketOptions) {
  const port = await serveWith(options, TLS_SERVER_OPTIONS);
  return readKeepAlive(
    tls.connect({ host: TEST_HOST, port, ...TLS_CLIENT_OPTIONS }),
  );
}

describe("Options of an accepted socket", () => {
  let highWaterMark: number | undefined;

  restoreServersAfterEach();

  before(() => {
    registerHandler(
      ROUTE_ID,
      {
        mode: "handler",
        method: "get",
        location: ROUTE_PATH,
        priority: HandlerPriority.NORMAL,
      },
      ({ rawRequest }) => {
        highWaterMark = rawRequest.socket.writableHighWaterMark;
      },
    );
  });

  after(() => unregisterHandler(ROUTE_ID));

  it("drops no connection of a burst of 1,000 clients", async function () {
    if (process.platform !== "linux") {
      this.skip();
    }
    const port = await serveWith({});
    const startedAt = Date.now();

    const clients = await Promise.all(
      Array.from({ length: BURST_SIZE }, () => connect(port)),
    );

    const duration = Date.now() - startedAt;
    clients.forEach((client) => client.destroy());
    assert.ok(duration < BURST_DEADLINE_MS, `The burst took ${duration} ms`);
  });

  it("turns Nagle's algorithm off by default, as an http server does", async () => {
    const port = await serveWith({});

    assert.deepEqual((await acceptRequest(port)).noDelay, [[true]]);
  });

  it("leaves Nagle's algorithm on when noDelay is false", async () => {
    const port = await serveWith({ noDelay: false });

    assert.deepEqual((await acceptRequest(port)).noDelay, []);
  });

  it("applies the configured keepAlive and highWaterMark", async () => {
    const port = await serveWith({
      keepAlive: true,
      keepAliveInitialDelay: KEEP_ALIVE_DELAY_S * 1000,
      highWaterMark: HIGH_WATER_MARK,
    });

    const { keepAlive } = await acceptRequest(port);

    assert.deepEqual(keepAlive, [[true, KEEP_ALIVE_DELAY_S]]);
    assert.equal(highWaterMark, HIGH_WATER_MARK);
  });

  it("keeps an idle connection open for 65 s by default", async () => {
    assert.equal(await readKeepAliveOverHttp({}), "timeout=65");
  });

  it("keeps an idle https connection open for 65 s by default", async () => {
    assert.equal(await readKeepAliveOverHttps({}), "timeout=65");
  });

  it("applies the configured keepAliveTimeout", async () => {
    const options = { keepAliveTimeout: 5000 };

    assert.equal(await readKeepAliveOverHttp(options), "timeout=5");
  });

  it("applies the configured keepAliveTimeout over https", async () => {
    const options = { keepAliveTimeout: 5000 };

    assert.equal(await readKeepAliveOverHttps(options), "timeout=5");
  });
});
