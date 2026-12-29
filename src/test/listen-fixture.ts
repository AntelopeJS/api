import sinon from "sinon";
import * as net from "node:net";
import * as coreRuntime from "@antelopejs/interface-core/runtime";

import { setDevMode } from "../dev-mode";
import type { Config } from "../server-config";
import {
  configure,
  getConfig,
  getListeningEndpoints,
  start,
  stop,
} from "../index";

export const TEST_HOST = "127.0.0.1";
export const PUBLIC_BASE_URL = "https://api.example.com";

const LISTEN_POLL_INTERVAL_MS = 50;
const LISTEN_POLL_TIMEOUT_MS = 2000;

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function occupyPort(port: number): Promise<net.Server> {
  return new Promise((resolve, reject) => {
    const blocker = net.createServer();
    blocker.once("error", reject);
    blocker.listen(port, TEST_HOST, () => resolve(blocker));
  });
}

export function closeServer(server: net.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

export function singleServerConfig(port: number, host = TEST_HOST): Config {
  return {
    autoListen: false,
    publicBaseUrl: PUBLIC_BASE_URL,
    servers: [{ protocol: "http", host, port }],
  };
}

async function waitForListening(): Promise<void> {
  const deadline = Date.now() + LISTEN_POLL_TIMEOUT_MS;
  while (getListeningEndpoints().length === 0) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for servers to listen");
    }
    await delay(LISTEN_POLL_INTERVAL_MS);
  }
}

/**
 * Stubs the core runtime as a dev or production project and returns the
 * `RegisterDevServer` stub.
 */
export function stubRuntime(dev: boolean): sinon.SinonStub {
  sinon
    .stub(coreRuntime, "GetRuntimeInfo")
    .resolves({ dev, projectPath: "", env: "test" });
  return sinon.stub(coreRuntime, "RegisterDevServer").resolves();
}

/**
 * Registers hooks for the enclosing `describe`: each test ends with the
 * servers stopped and sinon restored, and the suite ends with the test
 * project's own configuration listening again.
 */
export function restoreServersAfterEach(): void {
  let originalConfig: ReturnType<typeof getConfig>;

  before(() => {
    originalConfig = getConfig();
  });

  after(async () => {
    if (!originalConfig.servers?.length) {
      return;
    }

    configure(originalConfig);
    start();
    if (originalConfig.autoListen !== false) {
      await waitForListening();
    }
  });

  afterEach(async () => {
    await stop();
    sinon.restore();
    setDevMode(false);
  });
}
