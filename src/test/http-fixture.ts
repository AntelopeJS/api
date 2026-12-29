import type * as net from "node:net";
import { createServer, type Server } from "node:http";

import { isAddressInfo } from "../port-binding";
import { requestListener } from "../server";

export const TEST_HOST = "127.0.0.1";

export function listen(server: net.Server): Promise<number> {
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

export function close(server: net.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

export async function startHttpServer(): Promise<{
  server: Server;
  port: number;
  baseUrl: string;
}> {
  const server = createServer(
    (req, res) => void requestListener(req, res, "http"),
  );
  const port = await listen(server);
  return { server, port, baseUrl: `http://${TEST_HOST}:${port}` };
}
