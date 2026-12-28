import assert from "node:assert";
import * as net from "node:net";
import { createServer, type Server } from "node:http";
import { HandlerPriority } from "@antelopejs/interface-api";
import { Events } from "@antelopejs/interface-core/modules";

import {
  registerHandler,
  type RouteCallback,
  unregisterHandler,
  upgradeListener,
} from "../server";
import { isAddressInfo } from "../port-binding";

const TEST_HOST = "127.0.0.1";
const SOCKET_PATH = "/crash/socket";
const HANDLER_ID = "websocket-crash-handler";
const PREFIX_ID = "websocket-crash-prefix";

const UPGRADE_HEAD = [
  `GET ${SOCKET_PATH} HTTP/1.1`,
  `Host: ${TEST_HOST}`,
  "Upgrade: websocket",
  "Connection: Upgrade",
  `Sec-WebSocket-Key: ${Buffer.from("the sample nonce").toString("base64")}`,
  "Sec-WebSocket-Version: 13",
  "",
  "",
].join("\r\n");

function listen(server: Server): Promise<number> {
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Registers the WebSocket handler, and a prefix when one is given. */
function registerSocket(prefix?: RouteCallback): void {
  if (prefix) {
    registerHandler(
      PREFIX_ID,
      { mode: "prefix", method: "GET", location: SOCKET_PATH },
      prefix,
    );
  }
  registerHandler(
    HANDLER_ID,
    {
      mode: "websocket",
      method: "GET",
      location: SOCKET_PATH,
      priority: HandlerPriority.NORMAL,
    },
    (context) => {
      assert.ok(context.connection);
      context.connection.on("message", () => undefined);
      context.connection.on("close", () => undefined);
    },
  );
}

describe("A WebSocket client cannot crash the process", () => {
  let server: Server;
  let port: number;
  const crashes: unknown[] = [];
  const record: NodeJS.UncaughtExceptionListener = (error) => {
    crashes.push(error);
  };

  before(async () => {
    Events.ModulesStarted.emit();
    server = createServer();
    server.on("upgrade", (req, socket, head) => {
      void upgradeListener(req, socket, head, "ws");
    });
    port = await listen(server);
    process.on("uncaughtException", record);
  });

  afterEach(() => {
    unregisterHandler(HANDLER_ID);
    unregisterHandler(PREFIX_ID);
  });

  after(async () => {
    process.off("uncaughtException", record);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("survives a malformed frame from a handler without an error listener", async () => {
    registerSocket();
    const socket = net.connect(port, TEST_HOST);
    socket.on("error", () => undefined);
    socket.once("data", () => {
      socket.write(Buffer.from([0x81, 0x01, 0x61]));
    });
    socket.write(UPGRADE_HEAD);
    await delay(200);
    socket.destroy();

    assert.deepEqual(crashes, []);
  });

  it("survives a reset while an asynchronous prefix runs", async () => {
    registerSocket(async () => {
      await delay(150);
    });
    const socket = net.connect(port, TEST_HOST);
    socket.on("error", () => undefined);
    socket.write(UPGRADE_HEAD);
    await delay(40);
    socket.resetAndDestroy();
    await delay(250);

    assert.deepEqual(crashes, []);
  });
});
