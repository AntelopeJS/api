import type { WebSocket } from "ws";
import type {
  HTTPBody,
  HTTPResult,
  RequestContext as BaseRequestContext,
} from "@antelopejs/interface-api";

import type { Awaitable } from "./thenable";

/** What a route returns: the body of the response it answers with, an `HTTPResult`, or nothing. */
export type RouteResult = HTTPResult | HTTPBody | undefined | void;

export interface RouteCallback {
  (context: RequestContext): Awaitable<RouteResult>;
  /** The registered route this callback runs, for a route registered through the interface. */
  matchedRoute?: BaseRequestContext["matchedRoute"];
}

export interface RequestContext extends BaseRequestContext {
  connection?: WebSocket;
}
