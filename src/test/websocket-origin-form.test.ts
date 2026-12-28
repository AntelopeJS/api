import assert from "node:assert";
import * as net from "node:net";
import { createServer, type Server } from "node:http";
import { Events } from "@antelopejs/interface-core/modules";

import { registerHandler, unregisterHandler, upgradeListener } from "../server";
import { isDevMode, setDevMode } from "../dev-mode";
import { configure, getConfig, setCorsConfig } from "../index";
import { isAddressInfo } from "../port-binding";

const TEST_HOST = "127.0.0.1";
const SOCKET_PATH = "/origin-form/socket";
const HANDLER_ID = "origin-form-handler";
const OTHER_ORIGIN = "https://other.example";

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

/** The status line of an upgrade sent with a raw request target and origin. */
function upgradeStatus(
  port: number,
  target: string,
  origin: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, TEST_HOST);
    let answer = "";
    socket.setEncoding("latin1");
    socket.on("data", (chunk: string) => {
      answer += chunk;
    });
    socket.on("close", () => resolve(answer.split("\r\n")[0]));
    socket.on("error", reject);
    socket.write(
      [
        `GET ${target} HTTP/1.1`,
        `Host: ${TEST_HOST}:${port}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Key: ${Buffer.from("the sample nonce").toString("base64")}`,
        "Sec-WebSocket-Version: 13",
        `Origin: ${origin}`,
        "",
        "",
      ].join("\r\n"),
    );
  });
}

describe("WebSocket upgrade origin-form target", () => {
  let server: Server;
  let port: number;
  let originalConfig: ReturnType<typeof getConfig>;
  let originalDevMode: boolean;

  before(async () => {
    originalConfig = getConfig();
    originalDevMode = isDevMode();
    setDevMode(false);
    configure({ servers: [], publicBaseUrl: "https://api.example.com" });
    setCorsConfig({ allowedOrigins: "https://app.example.com" });
    Events.ModulesStarted.emit();
    registerHandler(
      HANDLER_ID,
      { mode: "websocket", method: "GET", location: SOCKET_PATH },
      () => undefined,
    );
    server = createServer();
    server.on("upgrade", (req, socket, head) => {
      void upgradeListener(req, socket, head, "ws");
    });
    port = await listen(server);
  });

  after(async () => {
    unregisterHandler(HANDLER_ID);
    configure(originalConfig);
    setDevMode(originalDevMode);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("refuses an unlisted origin and does not let a // target adopt it", async () => {
    const [plain, bypass] = await Promise.all([
      upgradeStatus(port, SOCKET_PATH, OTHER_ORIGIN),
      upgradeStatus(port, `//other.example${SOCKET_PATH}`, OTHER_ORIGIN),
    ]);

    assert.match(plain, /403/);
    assert.match(bypass, /403/);
  });
});
