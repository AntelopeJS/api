import type { IncomingMessage, ServerResponse } from "node:http";
import { finished, type Duplex } from "node:stream";
import { HTTPResult } from "@antelopejs/interface-api";
import { Logging } from "@antelopejs/interface-core/logging";

import { writeStreamOf } from "./compression";

/**
 * The URL of `req`, or `undefined` when its target and `Host` header do not
 * form one, such as the target `//` or the host `a b`.
 */
export function requestUrl(
  req: IncomingMessage,
  protocol: string,
): URL | undefined {
  return (
    URL.parse(
      req.url || "",
      `${protocol}://${req.headers.host || "localhost"}`,
    ) ?? undefined
  );
}

/** The answer to a request whose URL {@link requestUrl} cannot parse. */
export function badRequest(): HTTPResult {
  return new HTTPResult(400, "Bad Request");
}

/** The code of a Node error, else its name: never its message, which may quote a header value. */
function failureCode(cause: unknown): string {
  if (!(cause instanceof Error)) {
    return "non-Error value";
  }
  return "code" in cause ? String(cause.code) : cause.name;
}

/**
 * Ends `res` after its answer failed to go out: a plain 500 when no header
 * was sent, else the connection is closed. Logs the failure once, by its
 * code, so a header value that failed validation never reaches the log.
 * Never throws.
 */
export function failResponse(res: ServerResponse, cause: unknown): void {
  if (res.destroyed || res.writableEnded) {
    return;
  }
  try {
    Logging.Error(
      `Unable to send the answer to ${res.req?.method ?? "?"}: ${failureCode(cause)}`,
    );
    if (res.headersSent) {
      res.destroy();
      return;
    }
    for (const name of res.getHeaderNames()) {
      res.removeHeader(name);
    }
    res
      .writeHead(500, "Internal Server Error", {
        "Content-Type": "text/plain",
        "Content-Length": 21,
      })
      .end("Internal Server Error");
  } catch {
    res.destroy();
  }
}

/**
 * Ends `res` through {@link failResponse} when the stream body of `response`
 * fails, or closes before its end.
 */
export function failOnStreamError(
  response: HTTPResult,
  res: ServerResponse,
): void {
  if (response.isStream()) {
    finished(writeStreamOf(response), { writable: false }, (cause) => {
      if (cause) {
        failResponse(res, cause);
      }
    });
  }
}

/**
 * Lets the stream body of a `response` that is not sent fail unheard: its
 * producer may still end it with an error, which nobody else listens for.
 */
export function abandonStream(response: HTTPResult): void {
  if (response.isStream()) {
    writeStreamOf(response).on("error", () => undefined);
  }
}

/**
 * Destroys the stream body of `response` when `res` closes before the whole
 * body reached it, or at once when `res` is already closed, so the producer of
 * the body stops when its client leaves.
 */
export function destroyStreamOnClose(
  response: HTTPResult,
  res: ServerResponse,
): void {
  if (!response.isStream()) {
    return;
  }
  const body = writeStreamOf(response);
  if (res.destroyed) {
    body.destroy();
    return;
  }
  res.once("close", () => {
    if (!res.writableEnded) {
      body.destroy();
    }
  });
}

/**
 * Waits for the handling of an upgrade request. When it fails, ends `res`
 * through {@link failResponse}, and closes `socket` when no answer holds it,
 * such as after the upgrade. Never rejects.
 */
export async function failUpgradeOnError(
  handling: Promise<void>,
  res: ServerResponse,
  socket: Duplex,
): Promise<void> {
  try {
    await handling;
  } catch (cause) {
    failResponse(res, cause);
    if (!res.socket) {
      socket.destroy();
    }
  }
}
