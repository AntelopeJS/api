import assert from "node:assert";
import { once } from "node:events";
import * as net from "node:net";
import { Events } from "@antelopejs/interface-core/modules";

import { isAddressInfo } from "../port-binding";
import { registerHandler, unregisterHandler } from "../server";
import { createConfiguredServer } from "../server-factory";

const TEST_HOST = "127.0.0.1";
const HTTP_PATH = "/long-host/http";
const SOCKET_PATH = "/long-host/socket";
const LABEL = "a".repeat(63);
const LONGEST_NAME = `${LABEL}.${LABEL}.${LABEL}.${"a".repeat(61)}`;
const LONGEST_AUTHORITY = `${LONGEST_NAME}.:65535`;
const TOO_LONG_AUTHORITY = `a${LONGEST_AUTHORITY}`;
const ENCODED_HOST = "%E4%B8%80".repeat(100);
const UPGRADE_HEAD = [
  "Upgrade: websocket",
  "Connection: Upgrade",
  `Sec-WebSocket-Key: ${Buffer.from("the sample nonce").toString("base64")}`,
  "Sec-WebSocket-Version: 13",
];

describe("A request that names a long host", () => {
  let server: net.Server;
  let port: number;

  async function statusOf(
    target: string,
    host: string,
    head: string[],
  ): Promise<string> {
    const socket = net.connect(port, TEST_HOST);
    let answer = "";
    socket.setEncoding("latin1");
    socket.on("data", (chunk: string) => {
      answer += chunk;
    });
    socket.write(
      [`GET ${target} HTTP/1.1`, `Host: ${host}`, ...head, "", ""].join("\r\n"),
    );
    await once(socket, "close");
    return answer.split(" ")[1];
  }

  before(async () => {
    Events.ModulesStarted.emit();
    registerHandler(
      HTTP_PATH,
      { mode: "handler", method: "GET", location: HTTP_PATH },
      () => "ok",
    );
    registerHandler(
      SOCKET_PATH,
      { mode: "websocket", method: "GET", location: SOCKET_PATH },
      ({ connection }) => connection?.terminate(),
    );
    server = createConfiguredServer({ protocol: "http" });
    server.listen(0, TEST_HOST);
    await once(server, "listening");
    const address = server.address();
    assert.ok(isAddressInfo(address));
    port = address.port;
  });

  after(async () => {
    unregisterHandler(HTTP_PATH);
    unregisterHandler(SOCKET_PATH);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  for (const { kind, path, head, accepted } of [
    {
      kind: "a request",
      path: HTTP_PATH,
      head: ["Connection: close"],
      accepted: "200",
    },
    {
      kind: "a WebSocket upgrade",
      path: SOCKET_PATH,
      head: UPGRADE_HEAD,
      accepted: "101",
    },
  ]) {
    it(`accepts the longest host name with a port in ${kind}`, async () => {
      assert.deepEqual(
        await Promise.all([
          statusOf(path, `${LONGEST_NAME}:65535`, head),
          statusOf(path, LONGEST_AUTHORITY, head),
          statusOf(`http://${LONGEST_AUTHORITY}${path}`, TEST_HOST, head),
          statusOf(`${path}?next=//${ENCODED_HOST}`, TEST_HOST, head),
        ]),
        [accepted, accepted, accepted, accepted],
      );
    });

    it(`answers 400 to a longer host in ${kind}`, async () => {
      assert.deepEqual(
        await Promise.all([
          statusOf(path, TOO_LONG_AUTHORITY, head),
          statusOf(path, ENCODED_HOST, head),
          statusOf(`http://${TOO_LONG_AUTHORITY}${path}`, TEST_HOST, head),
          statusOf(`http://${ENCODED_HOST}${path}`, TEST_HOST, head),
          statusOf(`http://${TEST_HOST}${path}`, ENCODED_HOST, head),
          statusOf(`/${ENCODED_HOST}${path}`, "/", head),
        ]),
        ["400", "400", "400", "400", "400", "400"],
      );
    });
  }
});
