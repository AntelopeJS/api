import * as net from "node:net";
import * as tls from "node:tls";

import type { ServerConfig } from "./server-config";
import {
  buildCandidatePorts,
  isPortInUseError,
  resolveBoundPort,
  resolveRequestedPort,
} from "./port-binding";

interface ListenerAddress {
  host?: string;
  /** The port read from the bound socket. */
  port: number;
  /** The port the configuration asked for, before any fallback. */
  requestedPort: number;
}

/**
 * The listening socket of a configured server, bound once and served later.
 *
 * The socket is bound during `provide`, so the published `API_PORT` is
 * the port read back from it, and it stays open until `stop`: the http or
 * https server never binds a port of its own. Connections accepted before
 * `serve` are queued paused and unread, then handed to the server with
 * everything that follows, like Go's `net.Listen` followed by
 * `http.Serve`. The listener accepts every connection itself, so it
 * applies the socket options an http or https server would apply on
 * accept: `noDelay`, on by default, `keepAlive`, `keepAliveInitialDelay`
 * and `highWaterMark`.
 */
export interface BoundListener extends ListenerAddress {
  /** The bound socket, as the dev registry reads it. */
  socket: net.Server;
  /** Hands every queued and future connection to `server`. */
  serve: (server: net.Server) => void;
  /**
   * Stops accepting and frees the port once every connection has ended.
   * Unserved connections are dropped at once, and served ones that never
   * started a request once `FIRST_REQUEST_GRACE_MS` old; the others get
   * `gracePeriodMs` to finish before they are destroyed.
   */
  close: (gracePeriodMs: number) => Promise<void>;
}

/**
 * Raised when no port could be bound for a configured server.
 */
export class PortReservationError extends Error {
  override readonly name = "PortReservationError";
  readonly code = "EADDRINUSE";
}

interface ListenAttempt {
  socket?: net.Server;
  error?: NodeJS.ErrnoException;
}

/** A connection as it was when its TLS handshake ended. */
interface Handshake {
  secured: tls.TLSSocket;
  /** The encrypted bytes read from the connection by then. */
  bytesRead: number;
}

const UNSERVED_GRACE_PERIOD_MS = 0;
/**
 * How many connections may wait to be accepted. The system lowers it to its
 * own limit, `net.core.somaxconn` on Linux. Past it the system drops a new
 * connection, and its client tries again only after a second.
 */
const MAX_BACKLOG = 65_535;
/**
 * How old a silent connection must be for a close to drop it. A client that
 * has just connected may have its first request on the way: over TLS 1.2 it
 * arrives two round trips after the connection.
 */
const FIRST_REQUEST_GRACE_MS = 500;

const STRICT_PORT_HINT =
  " Port fallback is disabled; set strictPort to false in development to accept the next free port.";

function listenOnce(
  port: number,
  config: ServerConfig,
): Promise<ListenAttempt> {
  return new Promise((resolve) => {
    const socket = net.createServer({
      pauseOnConnect: true,
      noDelay: config.noDelay ?? true,
      keepAlive: config.keepAlive,
      keepAliveInitialDelay: config.keepAliveInitialDelay,
      highWaterMark: config.highWaterMark,
    });
    socket.once("error", (error: NodeJS.ErrnoException) => resolve({ error }));
    socket.listen({ port, host: config.host, backlog: MAX_BACKLOG }, () =>
      resolve({ socket }),
    );
  });
}

/**
 * Hands a paused connection to `server`. Emitting `connection` is how a
 * server takes over a socket it did not accept; https wraps it in TLS.
 */
function handOver(server: net.Server, connection: net.Socket): void {
  server.emit("connection", connection);
  connection.resume();
}

/**
 * Makes `server` treat `connection` events as its own. The server never
 * calls `listen()`, and `listening` is the event that arms its connection
 * tracking: request and headers timeouts, and closing idle keep-alive
 * connections on `close()`.
 */
function adoptAsListening(server: net.Server): void {
  server.emit("listening");
}

/** Records when `connection` was accepted, until it closes. */
function trackConnection(
  connections: Map<net.Socket, number>,
  connection: net.Socket,
): void {
  connections.set(connection, performance.now());
  connection.once("close", () => connections.delete(connection));
}

function addressesOf(socket: net.Socket): string {
  return `${socket.localAddress} ${socket.remoteAddress} ${socket.remotePort}`;
}

/**
 * Records in `handshakes` the end of each TLS handshake of `server`, under
 * the connection it ran on. Node hands over the secured socket without that
 * connection, so the two are matched by their addresses.
 */
function trackHandshakes(
  server: tls.Server,
  handshakes: WeakMap<net.Socket, Handshake>,
): void {
  const connections = new Map<string, net.Socket>();
  server.on("connection", (connection: net.Socket) => {
    const addresses = addressesOf(connection);
    connections.set(addresses, connection);
    connection.once("close", () => connections.delete(addresses));
  });
  server.on("secureConnection", (secured) => {
    const connection = connections.get(addressesOf(secured));
    if (connection) {
      const { bytesRead } = connection;
      handshakes.set(connection, { secured, bytesRead });
    }
  });
}

/**
 * Tells whether no byte of a request has arrived on `connection`. Over TLS,
 * encrypted bytes read since the handshake may be a record still incomplete,
 * which the secured socket does not count yet.
 */
function isSilent(connection: net.Socket, handshake?: Handshake): boolean {
  if (!handshake) {
    return connection.bytesRead === 0;
  }
  return (
    handshake.secured.bytesRead === 0 &&
    connection.bytesRead === handshake.bytesRead
  );
}

/**
 * Runs `callback` once the bytes that have already reached this machine are
 * read. The first turn of the event loop may be past its read phase; the
 * second goes through a whole one.
 */
function afterPendingReads(callback: () => void): void {
  setImmediate(() => setImmediate(callback));
}

/**
 * Stops accepting and resolves once every accepted connection has ended,
 * destroying the silent ones once they are `FIRST_REQUEST_GRACE_MS` old, as
 * `server.close()` only does for connections that already served a request,
 * and the others still open after `gracePeriodMs`.
 */
function closeSocket(
  socket: net.Server,
  connections: Map<net.Socket, number>,
  handshakes: WeakMap<net.Socket, Handshake>,
  gracePeriodMs: number,
): Promise<void> {
  return new Promise((resolve) => {
    afterPendingReads(() => {
      const now = performance.now();
      connections.forEach((acceptedAt, connection) => {
        const destroyIfSilent = () => {
          if (isSilent(connection, handshakes.get(connection))) {
            connection.destroy();
          }
        };
        const remaining = acceptedAt + FIRST_REQUEST_GRACE_MS - now;
        if (remaining <= 0) {
          destroyIfSilent();
          return;
        }
        const drop = setTimeout(destroyIfSilent, remaining);
        connection.once("close", () => clearTimeout(drop));
      });
    });
    const forcedClose = setTimeout(() => {
      connections.forEach((_, connection) => connection.destroy());
    }, gracePeriodMs);
    socket.close(() => {
      clearTimeout(forcedClose);
      resolve();
    });
  });
}

/**
 * Turns a bound socket into a listener. Until served it does not keep the
 * process alive, so a boot that fails after `provide` still exits.
 */
function createListener(
  socket: net.Server,
  address: ListenerAddress,
): BoundListener {
  const queued = new Map<net.Socket, number>();
  const connections = new Map<net.Socket, number>();
  const handshakes = new WeakMap<net.Socket, Handshake>();
  let target: net.Server | undefined;

  socket.unref();
  socket.on("connection", (connection: net.Socket) => {
    trackConnection(connections, connection);
    if (target) {
      handOver(target, connection);
      return;
    }
    trackConnection(queued, connection);
  });

  return {
    ...address,
    socket,
    serve: (server) => {
      target = server;
      socket.ref();
      adoptAsListening(server);
      if (server instanceof tls.Server) {
        trackHandshakes(server, handshakes);
      }
      queued.forEach((_, connection) => handOver(server, connection));
      queued.clear();
    },
    close: (gracePeriodMs) =>
      closeSocket(
        socket,
        connections,
        handshakes,
        target ? gracePeriodMs : UNSERVED_GRACE_PERIOD_MS,
      ),
  };
}

function buildBindError(
  config: ServerConfig,
  requestedPort: number,
  allowPortFallback: boolean,
): PortReservationError {
  const reason = `Unable to bind port ${requestedPort} for the ${config.protocol} server: the port is already in use.`;
  return new PortReservationError(
    allowPortFallback ? reason : `${reason}${STRICT_PORT_HINT}`,
  );
}

/**
 * Binds the port a server is configured for, falling back to the next
 * free ports then to an OS-assigned one when `allowPortFallback` is set.
 */
async function bindListener(
  config: ServerConfig,
  allowPortFallback: boolean,
): Promise<BoundListener> {
  const requestedPort = resolveRequestedPort(config);

  for (const candidatePort of buildCandidatePorts(
    requestedPort,
    allowPortFallback,
  )) {
    const { socket, error } = await listenOnce(candidatePort, config);
    if (socket) {
      return createListener(socket, {
        host: config.host,
        port: resolveBoundPort(socket, candidatePort),
        requestedPort,
      });
    }
    if (!isPortInUseError(error)) {
      throw error;
    }
  }

  throw buildBindError(config, requestedPort, allowPortFallback);
}

/**
 * Binds a listener for every configured server and writes the bound port
 * back into its configuration, so the published config variables and the
 * served socket agree on a single value.
 */
export async function bindServerPorts(
  configs: ServerConfig[],
  allowPortFallback: boolean,
): Promise<BoundListener[]> {
  const listeners: BoundListener[] = [];

  try {
    for (const config of configs) {
      const listener = await bindListener(config, allowPortFallback);
      config.port = listener.port;
      listeners.push(listener);
    }
  } catch (error) {
    await closeListeners(listeners, UNSERVED_GRACE_PERIOD_MS);
    throw error;
  }

  return listeners;
}

/**
 * Tells whether `listeners` are bound exactly where `configs` ask, so
 * they can keep serving instead of being bound again.
 */
export function isBoundFor(
  listeners: BoundListener[],
  configs: ServerConfig[],
): boolean {
  return (
    listeners.length === configs.length &&
    listeners.every(
      (listener, index) =>
        listener.host === configs[index].host &&
        listener.port === resolveRequestedPort(configs[index]),
    )
  );
}

/**
 * Closes every listener, freeing their ports once their served
 * connections end or `gracePeriodMs` elapses.
 */
export function closeListeners(
  listeners: BoundListener[],
  gracePeriodMs: number,
): Promise<void> {
  return Promise.all(
    listeners.map((listener) => listener.close(gracePeriodMs)),
  ).then(() => undefined);
}
