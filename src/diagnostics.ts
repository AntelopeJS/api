import { tracingChannel } from "node:diagnostics_channel";

import type { HandlerResult } from "./route-level";
import type { RequestContext, RouteCallback } from "./request-context";

/** What every event of the `antelopejs.http.request` tracing channel carries. */
export interface HttpRequestDiagnostics {
  /** The request being served. Its `error` is what a handler threw, set before the response is sent. */
  readonly context: RequestContext;
  /** The location its handler is registered at, such as `/orders/:id`, or `undefined` when none matches. */
  readonly route: string | undefined;
}

/**
 * Publishes each request the startup gate lets through. A store bound to its
 * `start` channel holds for everything the request runs. `end` only closes the
 * synchronous part: the request is over once `context.rawResponse` closes.
 */
export const HttpRequests = tracingChannel<
  HttpRequestDiagnostics,
  HttpRequestDiagnostics
>("antelopejs.http.request");

/** The location a selected handler is registered at. One found by its exact path is registered at that path. */
export function locationOf(
  handler: HandlerResult | RouteCallback | undefined,
  exactPath: string,
): string | undefined {
  if (!handler) {
    return undefined;
  }
  return "location" in handler ? handler.location : exactPath;
}
