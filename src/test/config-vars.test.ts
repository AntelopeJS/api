import * as net from "node:net";
import assert from "node:assert";

import { LOOPBACK_HOST } from "../server-origin";
import { collectListeningEndpoints } from "../dev-registry";
import type { Config, ServerConfig } from "../server-config";
import { bindServerPorts, PortReservationError } from "../port-listener";
import {
  API_LOCAL_BASE_URL,
  API_PORT,
  API_PUBLIC_BASE_URL,
  configVars,
} from "../config-vars";
import {
  applyReservedPorts,
  configure,
  getConfig,
  getListeningEndpoints,
  listenServers,
  provide,
  start,
} from "../index";
import {
  closeServer,
  occupyPort,
  PUBLIC_BASE_URL,
  restoreServersAfterEach,
  singleServerConfig,
  stubRuntime,
  TEST_HOST,
} from "./listen-fixture";
import { listen } from "./http-fixture";

const PORT_IN_USE = { code: "EADDRINUSE" };
const BOUND_FREE_PORT = 25200;
const BOUND_STRICT_PORT = 25220;
const CONSTRUCT_FREE_PORT = 25230;
const CONSTRUCT_STRICT_PORT = 25250;
const SECONDARY_PORT = 25260;
const REBUILT_CONFIG_PORT = 25270;
const HELD_LISTENER_PORT = 25280;

function declaresConfigVarsFile(
  manifest: unknown,
): manifest is { antelopeJs: { configVarsFile: string } } {
  return (
    manifest instanceof Object &&
    "antelopeJs" in manifest &&
    manifest.antelopeJs instanceof Object &&
    "configVarsFile" in manifest.antelopeJs &&
    typeof manifest.antelopeJs.configVarsFile === "string"
  );
}

describe("Published config variables", () => {
  it("derives every variable from the first configured server", () => {
    const vars = configVars({
      publicBaseUrl: PUBLIC_BASE_URL,
      servers: [
        { protocol: "http", host: TEST_HOST, port: BOUND_FREE_PORT },
        { protocol: "http", host: TEST_HOST, port: SECONDARY_PORT },
      ],
    });

    assert.equal(vars[API_PORT], BOUND_FREE_PORT);
    assert.equal(
      vars[API_LOCAL_BASE_URL],
      `http://${TEST_HOST}:${BOUND_FREE_PORT}`,
    );
    assert.equal(vars[API_PUBLIC_BASE_URL], PUBLIC_BASE_URL);
  });

  it("publishes the default server on port 80 when no server is configured", () => {
    for (const config of [{}, { servers: [] }] satisfies Config[]) {
      const vars = configVars(config);

      assert.equal(vars[API_PORT], 80);
      assert.equal(vars[API_LOCAL_BASE_URL], `http://${LOOPBACK_HOST}:80`);
      assert.equal(vars[API_PUBLIC_BASE_URL], `http://${LOOPBACK_HOST}:80`);
    }
  });

  it("keeps publishing port 80 after the running default server is rebound", () => {
    const previous = getConfig();

    try {
      configure({});
      const [running] = getConfig().servers ?? [];
      running.port = SECONDARY_PORT;

      assert.equal(configVars({})[API_PORT], 80);
    } finally {
      configure(previous);
    }
  });

  it("maps every bind host to a connectable url host", () => {
    const hostCases = [
      { bindHost: undefined, urlHost: TEST_HOST },
      { bindHost: "0.0.0.0", urlHost: TEST_HOST },
      { bindHost: "::", urlHost: TEST_HOST },
      { bindHost: "[::]", urlHost: TEST_HOST },
      { bindHost: "localhost", urlHost: "localhost" },
      { bindHost: "192.168.1.5", urlHost: "192.168.1.5" },
      { bindHost: "::1", urlHost: "[::1]" },
      { bindHost: "[::1]", urlHost: "[::1]" },
    ];

    for (const { bindHost, urlHost } of hostCases) {
      const vars = configVars({
        publicBaseUrl: PUBLIC_BASE_URL,
        servers: [{ protocol: "http", host: bindHost, port: BOUND_FREE_PORT }],
      });

      assert.equal(
        vars[API_LOCAL_BASE_URL],
        `http://${urlHost}:${BOUND_FREE_PORT}`,
        `bind host ${String(bindHost)}`,
      );
    }
  });

  it("follows the protocol of the first configured server", () => {
    const vars = configVars({
      publicBaseUrl: PUBLIC_BASE_URL,
      servers: [{ protocol: "https", host: TEST_HOST, port: SECONDARY_PORT }],
    });

    assert.equal(
      vars[API_LOCAL_BASE_URL],
      `https://${TEST_HOST}:${SECONDARY_PORT}`,
    );
  });

  it("declares the file of its pure config variables function", () => {
    const manifest: unknown = require("../../package.json");
    assert.ok(declaresConfigVarsFile(manifest));

    assert.equal(
      require(`../../${manifest.antelopeJs.configVarsFile}`).configVars,
      configVars,
    );
  });

  it("strips trailing slashes from the configured public base url", () => {
    const vars = configVars({
      publicBaseUrl: `${PUBLIC_BASE_URL}//`,
      servers: [{ protocol: "http", host: TEST_HOST, port: BOUND_FREE_PORT }],
    });

    assert.equal(vars[API_PUBLIC_BASE_URL], PUBLIC_BASE_URL);
  });
});

describe("Port binding", () => {
  const blockers: net.Server[] = [];

  async function blockPort(port: number): Promise<void> {
    blockers.push(await occupyPort(port));
  }

  afterEach(async () => {
    await Promise.all(blockers.map((blocker) => closeServer(blocker)));
    blockers.length = 0;
  });

  it("closes every listener when one of them fails", async () => {
    await blockPort(BOUND_STRICT_PORT);

    await assert.rejects(
      bindServerPorts(
        [
          { protocol: "http", host: TEST_HOST, port: SECONDARY_PORT },
          { protocol: "http", host: TEST_HOST, port: BOUND_STRICT_PORT },
        ],
        false,
      ),
      (error: Error) =>
        error instanceof PortReservationError &&
        error.name === "PortReservationError" &&
        error.message.includes(String(BOUND_STRICT_PORT)),
    );

    const probe = await occupyPort(SECONDARY_PORT);
    await closeServer(probe);
  });
});

describe("Config variables publication", () => {
  const blockers: net.Server[] = [];

  async function blockPort(port: number): Promise<void> {
    blockers.push(await occupyPort(port));
  }

  restoreServersAfterEach();

  afterEach(async () => {
    await Promise.all(blockers.map((blocker) => closeServer(blocker)));
    blockers.length = 0;
  });

  it("re-applies the bound port to the configuration construct receives", async () => {
    stubRuntime(true);
    await blockPort(REBUILT_CONFIG_PORT);

    const vars = await provide(singleServerConfig(REBUILT_CONFIG_PORT));
    assert.equal(vars[API_PORT], REBUILT_CONFIG_PORT + 1);

    configure(singleServerConfig(REBUILT_CONFIG_PORT));
    assert.equal(getConfig().servers?.[0].port, REBUILT_CONFIG_PORT);

    applyReservedPorts();
    assert.equal(getConfig().servers?.[0].port, vars[API_PORT]);

    start();
    await listenServers();

    assert.equal(getListeningEndpoints()[0].port, vars[API_PORT]);
  });

  it("holds the bound port across a long provide to start window", async () => {
    stubRuntime(false);

    const vars = await provide(singleServerConfig(HELD_LISTENER_PORT));
    assert.equal(vars[API_PORT], HELD_LISTENER_PORT);
    assert.equal(vars[API_PUBLIC_BASE_URL], PUBLIC_BASE_URL);

    await assert.rejects(occupyPort(HELD_LISTENER_PORT), PORT_IN_USE);

    start();
    await listenServers();

    assert.equal(getListeningEndpoints()[0].port, HELD_LISTENER_PORT);
  });

  it("fails the boot when strictPort cannot bind the requested port", async () => {
    stubRuntime(true);
    await blockPort(CONSTRUCT_STRICT_PORT);

    const config = singleServerConfig(CONSTRUCT_STRICT_PORT);
    config.strictPort = true;

    await assert.rejects(provide(config), PortReservationError);
  });

  it("fails the boot when publicBaseUrl is missing outside of development", async () => {
    stubRuntime(false);

    const config = singleServerConfig(CONSTRUCT_FREE_PORT);
    delete config.publicBaseUrl;

    await assert.rejects(
      provide(config),
      /Missing required configuration key "publicBaseUrl"/,
    );
  });

  it("defaults publicBaseUrl to the local base url in development", async () => {
    stubRuntime(true);

    const config = singleServerConfig(CONSTRUCT_FREE_PORT);
    delete config.publicBaseUrl;

    const vars = await provide(config);

    assert.equal(
      vars[API_PUBLIC_BASE_URL],
      `http://${TEST_HOST}:${CONSTRUCT_FREE_PORT}`,
    );
  });
});

describe("Advertised host agreement", () => {
  const BIND_HOSTS = [
    undefined,
    "0.0.0.0",
    "::",
    "[::]",
    "localhost",
    "192.168.1.5",
    "api.internal",
    "::1",
    "[::1]",
  ];

  it("names the server identically in the dev registry and in API_LOCAL_BASE_URL", async () => {
    const server = net.createServer();
    const port = await listen(server);

    try {
      for (const host of BIND_HOSTS) {
        const servers: ServerConfig[] = [{ protocol: "http", host, port }];

        const [endpoint] = collectListeningEndpoints([server], servers);
        const vars = configVars({
          publicBaseUrl: PUBLIC_BASE_URL,
          servers,
        });

        assert.equal(
          `${endpoint.protocol}://${endpoint.host}:${endpoint.port}`,
          vars[API_LOCAL_BASE_URL],
          `bind host ${String(host)}`,
        );
      }
    } finally {
      await closeServer(server);
    }
  });
});
