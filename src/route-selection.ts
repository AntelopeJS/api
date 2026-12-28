import type { RouteCallback } from "./request-context";
import {
  findHeadHandler,
  findRouteHandler,
  type HandlerResult,
} from "./route-table";

export function isRouteCallback(
  handler: HandlerResult | RouteCallback | undefined,
): handler is RouteCallback {
  return typeof handler === "function";
}

export function matchedRouteOf(
  handler: HandlerResult | RouteCallback | undefined,
) {
  return isRouteCallback(handler)
    ? handler.matchedRoute
    : handler?.handler.matchedRoute;
}

/** The handler a request runs and the methods its prefixes, postfixes and monitors are registered under. */
export interface SelectedRoute {
  method: string;
  handler: HandlerResult | RouteCallback | undefined;
  methods: readonly string[];
}

function asSingleHandler(
  handler: ReturnType<typeof findRouteHandler>,
): HandlerResult | RouteCallback | undefined {
  return Array.isArray(handler) ? undefined : handler;
}

/**
 * Selects the handler for a request. A HEAD request without a HEAD handler
 * runs the handler a GET request would, one for any method included, together
 * with the HEAD and the GET middleware, so a GET guard covers both.
 */
export function selectRoute(
  method: string,
  path: string[],
  exactPath: string,
): SelectedRoute {
  const handler =
    method === "head"
      ? findHeadHandler(path, exactPath)
      : findRouteHandler("handler", method, path, exactPath);
  if (handler || method !== "head") {
    return { method, handler: asSingleHandler(handler), methods: [method] };
  }
  const getHandler = asSingleHandler(
    findRouteHandler("handler", "get", path, exactPath),
  );
  return {
    method,
    handler: getHandler,
    methods: getHandler ? [method, "get"] : [method],
  };
}
