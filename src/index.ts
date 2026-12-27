import type * as net from "node:net";
import { Logging } from "@antelopejs/interface-core/logging";
import { ImplementInterface } from "@antelopejs/interface-core";
import type { ConfigVars } from "@antelopejs/interface-core/config";
import type { DevServerEndpoint } from "@antelopejs/interface-core/runtime";

import { isDevMode, resolveDevMode } from "./dev-mode";
import { logServerStarted } from "./port-binding";
import {
  type Config,
  DEFAULT_DRAIN_GRACE_PERIOD_MS,
  resolveShutdownGracePeriod,
} from "./server-config";
import { assertPublicBaseUrl, configVars } from "./config-vars";
import { unwatchModulesLifecycle, watchModulesLifecycle } from "./startup-gate";
import { createConfiguredServer } from "./server-factory";
import { configure, getConfig, setCorsConfig } from "./module-config";

export { configure, getConfig, setCorsConfig };
import {
  type BoundListener,
  bindServerPorts,
  closeListeners,
  isBoundFor,
} from "./port-listener";
import {
  collectListeningEndpoints,
  registerDevServerEndpoints,
  shouldAllowPortFallback,
} from "./dev-registry";
import "./middlewares/cors";

let servers: net.Server[] = [];
let listening = false;
let listeners: BoundListener[] = [];
let closing: Promise<void> = Promise.resolve();
let binding: Promise<void> = Promise.resolve();

function releaseListeners(
  gracePeriodMs = resolveShutdownGracePeriod(getConfig()),
): Promise<void> {
  const pending = listeners;
  listeners = [];
  return closeListeners(pending, gracePeriodMs);
}

async function bindConfiguredPorts(): Promise<void> {
  await releaseListeners();

  const config = getConfig();
  listeners = await bindServerPorts(
    config.servers ?? [],
    await shouldAllowPortFallback(config),
  );
}

/**
 * Copies the bound ports onto the current configuration. Exposed for
 * tests, which reproduce the rebuilt configuration the core may hand to
 * `construct`.
 *
 * `provide` and `construct` receive the configuration through separate
 * substitution passes, so the object `construct` sees may be a rebuilt
 * copy carrying the originally requested ports again. Re-applying the
 * bound ports is what keeps the published `API_PORT` and the port the
 * module reports and logs identical, whatever the core hands over.
 */
export function applyReservedPorts(): void {
  const servers = getConfig().servers ?? [];
  listeners.forEach((listener, index) => {
    const serverConfig = servers[index];
    if (serverConfig) {
      serverConfig.port = listener.port;
    }
  });
}

async function publishConfigVars(): Promise<ConfigVars> {
  await bindConfiguredPorts();

  try {
    assertPublicBaseUrl(getConfig(), isDevMode());
    return configVars(getConfig());
  } catch (error) {
    await releaseListeners();
    throw error;
  }
}

/**
 * Publishes the module config variables, before any module constructs.
 *
 * Nothing has constructed at this point, so this path awaits no other
 * module's interface: it only reads the runtime information the core
 * registers before the module lifecycle starts, and binds the listening
 * socket the server is served from once it starts.
 */
export async function provide(config: Config): Promise<ConfigVars> {
  configure(config);
  await resolveDevMode();

  return publishConfigVars();
}

export async function construct(config: Config): Promise<void> {
  configure(config);
  applyReservedPorts();
  await resolveDevMode();

  void ImplementInterface(
    await import("@antelopejs/interface-api"),
    await import("./implementations/api"),
  );
  watchModulesLifecycle();
  start();
}

/**
 * Releases the servers and listening sockets along with the lifecycle
 * watch. The core does not call `stop` on a module that never became
 * active, as after a failed `construct`, yet `provide` and `construct`
 * already bound the ports.
 */
export async function destroy(): Promise<void> {
  unwatchModulesLifecycle();
  await stop();
}

function closeServers(): Promise<void> {
  const closing = servers.map(
    (server) =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  );
  servers = [];
  listening = false;
  return Promise.all(closing).then(() => undefined);
}

/**
 * Creates the configured servers and, unless `autoListen` is `false`,
 * serves them from the listening sockets. Calling it again replaces the
 * servers: the sockets stay bound and hand their connections to the new
 * ones.
 *
 * `construct` already calls it, so the port answers 503 with `Retry-After`
 * until every module has started: a pending connection tells a client
 * nothing and runs out the timeout of every proxy on the way.
 */
export function start(): void {
  void closeServers();
  servers = (getConfig().servers ?? []).map((serverConfig) =>
    createConfiguredServer(serverConfig),
  );

  if (getConfig().autoListen !== false) {
    listenServers().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      Logging.Error(`Unable to start listening servers: ${message}`);
    });
  }
}

export function getListeningEndpoints(): DevServerEndpoint[] {
  if (!listening) {
    return [];
  }

  return collectListeningEndpoints(
    listeners.map((listener) => listener.socket),
    getConfig().servers,
  );
}

async function bindUnlessBound(): Promise<void> {
  if (isBoundFor(listeners, getConfig().servers ?? [])) {
    return;
  }

  await bindConfiguredPorts();
}

/**
 * Binds the configured ports once the binds asked before have ended, so two
 * overlapping calls never compete for the same port.
 */
function ensureListeners(): Promise<void> {
  const bound = binding.then(bindUnlessBound);
  binding = bound.catch(() => undefined);
  return bound;
}

function serveListeners(): void {
  const configs = getConfig().servers ?? [];
  listeners.forEach((listener, index) => {
    listener.serve(servers[index]);
    logServerStarted(configs[index], listener.requestedPort, listener.port);
  });
}

/**
 * Serves the created servers from their listening sockets. The sockets
 * bound during `provide` are kept when the configuration still names
 * their address; otherwise — after a `stop`, when `provide` never ran, or
 * when the configuration changed — they are bound again. Servers replaced or
 * stopped during the bind are not served.
 */
export async function listenServers(): Promise<void> {
  if (listening || servers.length === 0) {
    return;
  }

  const requested = servers;
  listening = true;

  try {
    await ensureListeners();
  } catch (error) {
    if (servers === requested) {
      listening = false;
    }
    throw error;
  }

  if (servers !== requested) {
    return;
  }

  serveListeners();
  await registerDevServerEndpoints(getListeningEndpoints());
}

/**
 * Stops accepting connections and resolves once the requests in flight
 * have ended or `shutdownGracePeriodMs` has elapsed, including the
 * requests of a drain still in progress.
 */
export function stop(): Promise<void> {
  return close(resolveShutdownGracePeriod(getConfig()));
}

/**
 * The core's drain step at project shutdown, run before any module stops:
 * the requests in flight end while the modules their handlers call still
 * run. Without a configured `shutdownGracePeriodMs`, they get the 5 s the
 * core waits for the drain before it stops the modules; `stop` then still
 * waits for the requests of this drain.
 */
export function drain(): Promise<void> {
  return close(
    resolveShutdownGracePeriod(getConfig(), DEFAULT_DRAIN_GRACE_PERIOD_MS),
  );
}

function close(gracePeriodMs: number): Promise<void> {
  closing = Promise.all([
    closing,
    closeServers(),
    binding.then(() => releaseListeners(gracePeriodMs)),
  ]).then(() => undefined);
  return closing;
}
