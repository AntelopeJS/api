import type { WebSocket } from "ws";
import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  HTTPBody,
  HTTPResult,
  RegisteredRouteHandler,
} from "@antelopejs/interface-api";

import type { Awaitable } from "./thenable";

/** What a route returns: the body of the response it answers with, an `HTTPResult`, or nothing. */
export type RouteResult = HTTPResult | HTTPBody | undefined | void;

export interface RouteCallback {
  (context: RequestContext): Awaitable<RouteResult>;
  /** The registered route this callback runs, for a route registered through the interface. */
  matchedRoute?: RegisteredRouteHandler;
}

export interface RequestContext {
  rawRequest: IncomingMessage;
  rawResponse: ServerResponse;
  url: URL;
  routeParameters: Record<string, string>;
  response: HTTPResult;
  error?: unknown;
  connection?: WebSocket;
  /** The route selected for the request, set before the first prefix handler runs; undefined when none matches. */
  matchedRoute?: RegisteredRouteHandler;
}
