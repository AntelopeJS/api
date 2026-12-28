import assert from "node:assert";
import * as http from "node:http";
import { WebSocket } from "ws";
import { HandlerPriority, HTTPResult } from "@antelopejs/interface-api";
import { Events } from "@antelopejs/interface-core/modules";

import {
  type RouteCallback,
  registerHandler,
  unregisterHandler,
  upgradeListener,
} from "../server";
import { isDevMode, setDevMode } from "../dev-mode";
import { isAddressInfo } from "../port-binding";
import { configure, getConfig, setCorsConfig } from "../index";

const TEST_HOST = "127.0.0.1";
const SOCKET_PATH = "/refusal/socket";
const PREFIX_ID = "websocket-refusal-prefix";
const HANDLER_ID = "websocket-refusal-handler";
const MONITOR_ID = "websocket-refusal-monitor";
const PUBLIC_BASE_URL = "https://api.example.com/v1/";
const LISTED_ORIGIN = "https://app.example.com";
const OTHER_ORIGIN = "https://other.example";

interface Refusal {
  status: number;
  body: string;
  headers: http.IncomingHttpHeaders;
}

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, TEST_HOST, () => {
      const address = server.address();
      if (!isAddressInfo(address)) {
        throw new Error("Expected an IP server address");
      }
      resolve(address.port);
    });
  });
}

function readBody(response: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    response.setEncoding("utf8");
    response.on("data", (chunk: string) => {
      body += chunk;
    });
    response.on("end", () => resolve(body));
    response.on("error", reject);
  });
}

function socketClosed(response: http.IncomingMessage): Promise<void> {
  return new Promise((resolve) => {
    if (response.socket.closed) {
      resolve();
      return;
    }
    response.socket.once("close", () => resolve());
  });
}

function openRefused(port: number, path: string): Promise<Refusal> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://${TEST_HOST}:${port}${path}`);
    socket.on("open", () => {
      socket.close();
      reject(new Error("The upgrade was accepted"));
    });
    socket.on("unexpected-response", (_request, response) => {
      Promise.all([readBody(response), socketClosed(response)]).then(
        ([body]) =>
          resolve({
            status: response.statusCode ?? 0,
            body,
            headers: response.headers,
          }),
        reject,
      );
    });
    socket.on("error", reject);
  });
}

/** The status an upgrade sent with `origin` answers: 101 once it is accepted. */
function upgradeStatus(
  port: number,
  origin?: string,
  headers: http.OutgoingHttpHeaders = {},
): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://${TEST_HOST}:${port}${SOCKET_PATH}`, {
      origin,
      headers,
    });
    socket.on("upgrade", (response) => resolve(response.statusCode ?? 0));
    socket.on("open", () => socket.terminate());
    socket.on("unexpected-response", (_request, response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    socket.on("error", reject);
  });
}

function registerSocket(prefix: RouteCallback): void {
  registerHandler(
    PREFIX_ID,
    {
      mode: "prefix",
      method: "GET",
      location: SOCKET_PATH,
      priority: HandlerPriority.NORMAL,
    },
    prefix,
  );
  registerHandler(
    HANDLER_ID,
    {
      mode: "websocket",
      method: "GET",
      location: SOCKET_PATH,
      priority: HandlerPriority.NORMAL,
    },
    () => undefined,
  );
}

describe("WebSocket upgrade refusal", () => {
  let server: http.Server;
  let port: number;

  beforeEach(async () => {
    Events.ModulesStarted.emit();
    server = http.createServer();
    server.on("upgrade", (request, socket, head) => {
      void upgradeListener(request, socket, head, "ws");
    });
    port = await listen(server);
  });

  afterEach(async () => {
    unregisterHandler(PREFIX_ID);
    unregisterHandler(HANDLER_ID);
    unregisterHandler(MONITOR_ID);
    Events.ModulesStarted.emit();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("answers the HTTPResult a prefix returns", async () => {
    registerSocket(() => new HTTPResult(403, "private"));

    const refusal = await openRefused(port, SOCKET_PATH);

    assert.equal(refusal.status, 403);
    assert.equal(refusal.body, "private");
  });

  it("answers 500 with the message of an error a prefix throws", async () => {
    registerSocket(() => {
      throw new Error("prefix failed");
    });

    const refusal = await openRefused(port, SOCKET_PATH);

    assert.equal(refusal.status, 500);
    assert.equal(refusal.body, "prefix failed");
  });

  it("answers 404 when no WebSocket handler matches", async () => {
    const refusal = await openRefused(port, "/refusal/missing");

    assert.equal(refusal.status, 404);
    assert.equal(refusal.body, "Not Found");
  });

  it("answers the startup gate 503 while modules are stopping", async () => {
    registerSocket(() => undefined);
    Events.ModulesStopping.emit();

    const refusal = await openRefused(port, SOCKET_PATH);

    assert.equal(refusal.status, 503);
    assert.equal(refusal.headers["retry-after"], "1");
    assert.equal(refusal.body, "error.server_starting");
  });

  it("shows the monitors a handshake it refuses", async () => {
    registerSocket(() => undefined);
    const monitored = new Promise<number>((resolve) => {
      registerHandler(
        MONITOR_ID,
        { mode: "monitor", method: "GET", location: SOCKET_PATH },
        ({ connection, response }) => {
          assert.equal(connection, undefined);
          resolve(response.getStatus());
        },
      );
    });

    const answered = await new Promise<number | undefined>(
      (resolve, reject) => {
        http
          .get({
            host: TEST_HOST,
            port,
            path: SOCKET_PATH,
            headers: { Connection: "Upgrade", Upgrade: "websocket" },
          })
          .on("response", (response) => {
            response.resume();
            resolve(response.statusCode);
          })
          .on("error", reject);
      },
    );
    const unseen = new Promise<string>((resolve) => {
      setTimeout(() => resolve("not monitored"), 500);
    });

    assert.equal(answered, 400);
    assert.equal(await Promise.race([monitored, unseen]), 400);
  });

  it("answers 400 to a Host header that forms no URL, whatever the origin", async () => {
    registerSocket(() => undefined);
    const origins = [
      undefined,
      OTHER_ORIGIN,
      "null",
      "http://a b",
      `http://${TEST_HOST}:${port}`,
    ];

    assert.deepEqual(
      await Promise.all(
        origins.map((origin) => upgradeStatus(port, origin, { Host: "a b" })),
      ),
      origins.map(() => 400),
    );
  });
});

describe("WebSocket upgrade origin", () => {
  let server: http.Server;
  let port: number;
  let protocol: "ws" | "wss";
  let originalConfig: ReturnType<typeof getConfig>;
  let originalDevMode: boolean;

  const statusesOf = (origins: (string | undefined)[]) =>
    Promise.all(origins.map((origin) => upgradeStatus(port, origin)));

  beforeEach(async () => {
    originalConfig = getConfig();
    originalDevMode = isDevMode();
    setDevMode(false);
    configure({ servers: [], publicBaseUrl: PUBLIC_BASE_URL });
    Events.ModulesStarted.emit();
    registerSocket(() => undefined);
    protocol = "ws";
    server = http.createServer();
    server.on("upgrade", (request, socket, head) => {
      void upgradeListener(request, socket, head, protocol);
    });
    port = await listen(server);
  });

  afterEach(async () => {
    unregisterHandler(PREFIX_ID);
    unregisterHandler(HANDLER_ID);
    configure(originalConfig);
    setDevMode(originalDevMode);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("answers 403 to an origin the CORS configuration does not list", async () => {
    setCorsConfig({ allowedOrigins: [LISTED_ORIGIN, /\.example\.org$/] });

    assert.deepEqual(
      await statusesOf([
        OTHER_ORIGIN,
        `${LISTED_ORIGIN}.other.example`,
        "null",
        LISTED_ORIGIN,
        "https://app.example.org",
      ]),
      [403, 403, 403, 101, 101],
    );
  });

  it("accepts a request without an origin, and the server's own origins", async () => {
    setCorsConfig({ allowedOrigins: LISTED_ORIGIN });

    assert.deepEqual(
      await statusesOf([
        undefined,
        `http://${TEST_HOST}:${port}`,
        `https://${TEST_HOST}:${port}`,
        "https://api.example.com",
      ]),
      [101, 101, 101, 101],
    );
  });

  it("answers 403 to another port, scheme or host than the server's own", async () => {
    assert.deepEqual(
      await statusesOf([
        `http://${TEST_HOST}:${port + 1}`,
        `http://${TEST_HOST}`,
        `http://${TEST_HOST}:${port}.other.example`,
        "http://api.example.com",
      ]),
      [403, 403, 403, 403],
    );
  });

  it("refuses the http origin of its own host on a TLS server", async () => {
    protocol = "wss";

    assert.deepEqual(
      await statusesOf([
        `http://${TEST_HOST}:${port}`,
        `https://${TEST_HOST}:${port}`,
      ]),
      [403, 101],
    );
  });

  it("accepts only its own origins without a CORS configuration", async () => {
    assert.deepEqual(
      await statusesOf([
        OTHER_ORIGIN,
        "http://localhost:3000",
        `http://${TEST_HOST}:${port}`,
        undefined,
      ]),
      [403, 403, 101, 101],
    );
  });

  it("accepts loopback origins in development without a CORS configuration", async () => {
    setDevMode(true);

    assert.deepEqual(
      await statusesOf(["http://localhost:3000", OTHER_ORIGIN]),
      [101, 403],
    );
  });

  it("reads a wildcard as CORS does: a RegExp matches, the string * does not", async () => {
    setCorsConfig({ allowedOrigins: /.*/ });
    assert.equal(await upgradeStatus(port, OTHER_ORIGIN), 101);

    setCorsConfig({ allowedOrigins: "*" });
    assert.equal(await upgradeStatus(port, OTHER_ORIGIN), 403);
  });

  it("refuses the null origin when publicBaseUrl has no scheme", async () => {
    configure({ servers: [], publicBaseUrl: "localhost:8080" });

    assert.equal(await upgradeStatus(port, "null"), 403);
  });
});
