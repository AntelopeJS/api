import { tracingChannel } from "node:diagnostics_channel";

import type { RequestContext } from "./request-context";

/** The registered route a request runs, by name. */
export interface HttpRouteDiagnostics {
  /** Where the route is registered, such as `/orders/:id`. */
  readonly location: string;
  /** The class name of the controller that declares the handler. */
  readonly controller: string;
  /** The name of the handler method. */
  readonly handler: string;
  /** The module that registered the route, or `undefined` when it is unknown. */
  readonly module: string | undefined;
}

/** What every event of the `antelopejs.http.request` tracing channel carries. */
export interface HttpRequestDiagnostics {
  /** The method the client sent, such as `GET`. */
  readonly method: string;
  /** The route that answers, or `undefined` when none matches. */
  readonly route: HttpRouteDiagnostics | undefined;
  /** What the route threw, on the `error` event and those after it. */
  readonly error?: unknown;
}

/**
 * Publishes the prefixes, handler and postfixes of each HTTP request the
 * startup gate lets through. The span ends before the response is sent, and
 * reports an error for whatever the route throws, a thrown `HTTPResult`
 * included.
 */
export const HttpRequests = tracingChannel<
  HttpRequestDiagnostics,
  HttpRequestDiagnostics
>("antelopejs.http.request");

export function describeRequest({
  rawRequest,
  matchedRoute,
}: RequestContext): HttpRequestDiagnostics {
  const handler = matchedRoute?.handler;
  return {
    method: rawRequest.method ?? "GET",
    route: handler && {
      location: handler.location,
      controller: handler.controller.name,
      handler: handler.callback.name,
      module: handler.module,
    },
  };
}
