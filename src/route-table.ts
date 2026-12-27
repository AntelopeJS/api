import { HandlerPriority } from "@antelopejs/interface-api";

import type { RouteCallback } from "./request-context";
import {
  compileDynamicRoute,
  type DynamicRoute,
  type HandlerResult,
  type IndexedRouteCallback,
  RouteLevel,
} from "./route-level";
import { findHandlers, type HandlerSearch, isSettled } from "./route-search";

export type { HandlerResult } from "./route-level";

const HANDLER_MODES = [
  "handler",
  "prefix",
  "postfix",
  "monitor",
  "websocket",
] as const;

export type HandlerMode = (typeof HANDLER_MODES)[number];

type MethodTable = Map<string, RouteLevel>;

const ANY_METHOD = "any";

function methodKey(method: string | undefined): string {
  const key = method?.toLowerCase();
  return !key || key === "*" ? ANY_METHOD : key;
}

const roots: Record<HandlerMode, MethodTable> = {
  handler: new Map(),
  prefix: new Map(),
  postfix: new Map(),
  monitor: new Map(),
  websocket: new Map(),
};

const handlerCounts: Record<HandlerMode, number> = {
  handler: 0,
  prefix: 0,
  postfix: 0,
  monitor: 0,
  websocket: 0,
};

type HandlerLookupResult =
  | HandlerResult
  | RouteCallback
  | HandlerResult[]
  | undefined;
type ExactHandlerIndex = Map<string, Map<string, RouteCallback>>;

const exactHandlerIndexes = new WeakMap<MethodTable, ExactHandlerIndex>([
  [roots.handler, new Map()],
  [roots.websocket, new Map()],
]);

function updateExactHandler(
  source: MethodTable,
  method: string,
  level: RouteLevel,
  removedExactPath?: string,
) {
  const index = exactHandlerIndexes.get(source);
  const exactPath = level.handlers[0]?.exactPath ?? removedExactPath;
  if (!index || !exactPath) {
    return;
  }

  let methodIndex = index.get(method);
  if (level.handlers.length !== 1) {
    methodIndex?.delete(exactPath);
    if (methodIndex?.size === 0) {
      index.delete(method);
    }
    return;
  }

  if (!methodIndex) {
    methodIndex = new Map();
    index.set(method, methodIndex);
  }
  methodIndex.set(exactPath, level.handlers[0].callback);
}

function findForMethod(
  source: MethodTable,
  method: string,
  search: HandlerSearch,
): HandlerResult | RouteCallback | undefined {
  const level = source.get(method);
  if (!level) {
    return undefined;
  }
  if (!search.multi && search.exactPath) {
    const exactHandler = exactHandlerIndexes
      .get(source)
      ?.get(method)
      ?.get(search.exactPath);
    if (exactHandler) {
      return exactHandler;
    }
  }
  search.parameters = {};
  search.parameterCount = 0;
  findHandlers(search, 0, level);
  return isSettled(search) ? search.result[0] : undefined;
}

function getHandler(
  method: string,
  path: string[],
  source: MethodTable,
  exactPath: string,
): HandlerLookupResult {
  const search: HandlerSearch = {
    path,
    result: [],
    parameters: {},
    parameterCount: 0,
    multi: false,
    exactPath,
  };
  return (
    findForMethod(source, method, search) ??
    findForMethod(source, ANY_METHOD, search)
  );
}

/** Whether `level` holds no handler and no branch that leads to one. */
function isEmptyLevel(level: RouteLevel): boolean {
  return (
    level.handlers.length === 0 &&
    level.staticRoutes.size === 0 &&
    level.dynamicRouteList.length === 0 &&
    level.catchAllRoutes.length === 0
  );
}

function removeDynamicRoute(level: RouteLevel, route: DynamicRoute): void {
  const index = level.dynamicRouteList.indexOf(route);
  if (index !== -1) {
    level.dynamicRouteList.splice(index, 1);
  }
  for (const [part, candidate] of level.dynamicRoutes) {
    if (candidate === route) {
      level.dynamicRoutes.delete(part);
      return;
    }
  }
}

/**
 * Removes the handler `id` and the nodes its removal leaves empty, so sibling
 * parameters are tried in the order of the routes registered now.
 */
function removeHandlerFromLevel(
  id: string,
  level: RouteLevel,
  source: MethodTable,
  method: string,
): number {
  const handlerLength = level.handlers.length;
  const removedExactPath = level.handlers.find(
    (handler) => handler.id === id,
  )?.exactPath;
  level.handlers = level.handlers.filter((handler) => handler.id !== id);
  const removedCount = handlerLength - level.handlers.length;

  if (removedCount > 0) {
    updateExactHandler(source, method, level, removedExactPath);
    return removedCount;
  }

  for (const [part, child] of level.staticRoutes) {
    const staticRemovedCount = removeHandlerFromLevel(
      id,
      child,
      source,
      method,
    );
    if (staticRemovedCount > 0) {
      if (isEmptyLevel(child)) {
        level.staticRoutes.delete(part);
      }
      return staticRemovedCount;
    }
  }

  for (const route of level.dynamicRouteList) {
    const dynamicRemovedCount = removeHandlerFromLevel(
      id,
      route.sub,
      source,
      method,
    );
    if (dynamicRemovedCount > 0) {
      if (isEmptyLevel(route.sub)) {
        removeDynamicRoute(level, route);
      }
      return dynamicRemovedCount;
    }
  }

  for (const [index, catchAll] of level.catchAllRoutes.entries()) {
    const catchAllRemovedCount = removeHandlerFromLevel(
      id,
      catchAll.level,
      source,
      method,
    );
    if (catchAllRemovedCount > 0) {
      if (isEmptyLevel(catchAll.level)) {
        level.catchAllRoutes.splice(index, 1);
      }
      return catchAllRemovedCount;
    }
  }

  return 0;
}

function removeHandler(id: string, source: MethodTable): number {
  for (const [method, level] of source) {
    const removedCount = removeHandlerFromLevel(id, level, source, method);
    if (removedCount > 0) {
      if (isEmptyLevel(level)) {
        source.delete(method);
      }
      return removedCount;
    }
  }
  return 0;
}

/** Where a handler is registered: its mode, HTTP method (`any` when absent or `*`), location and priority. */
export interface RouteDefinition {
  mode: HandlerMode;
  method?: string;
  location: string;
  priority?: HandlerPriority;
}

export function registerHandler(
  id: string,
  route: RouteDefinition,
  handler: RouteCallback,
) {
  const { mode, method, location, priority = HandlerPriority.NORMAL } = route;
  const parts = location.split("/").filter((part) => part);
  const source = roots[mode];
  const routeMethod = methodKey(method);
  let level = source.get(routeMethod);
  if (!level) {
    level = new RouteLevel();
    source.set(routeMethod, level);
  }
  for (let i = 0; i < parts.length; ++i) {
    const part = parts[i];

    if (part.startsWith("::")) {
      const paramName = part.slice(2);
      if (!paramName) {
        throw new Error("Catch-all parameter must have a name");
      }

      const suffix = parts.slice(i + 1);
      for (const suffixPart of suffix) {
        if (suffixPart.indexOf(":") >= 0) {
          throw new Error("Dynamic segments after catch-all are not supported");
        }
      }

      const suffixKey = suffix.join("/");
      let catchAll = level.catchAllRoutes.find(
        (route) =>
          route.paramName === paramName && route.suffix.join("/") === suffixKey,
      );

      if (!catchAll) {
        catchAll = { paramName, suffix, level: new RouteLevel() };
        level.catchAllRoutes.push(catchAll);
      }

      level = catchAll.level;
      break;
    }

    if (part.indexOf(":") >= 0) {
      let route = level.dynamicRoutes.get(part);
      if (!route) {
        route = compileDynamicRoute(part);
        level.dynamicRoutes.set(part, route);
        level.dynamicRouteList.push(route);
      }
      level = route.sub;
    } else {
      let staticLevel = level.staticRoutes.get(part);
      if (!staticLevel) {
        staticLevel = new RouteLevel();
        level.staticRoutes.set(part, staticLevel);
      }
      level = staticLevel;
    }
  }
  const identifiableHandler: IndexedRouteCallback = {
    id,
    callback: handler,
    priority,
  };
  if (parts.every((part) => !part.includes(":"))) {
    identifiableHandler.exactPath = `/${parts.join("/")}`;
  }
  level.handlers.push(identifiableHandler);
  updateExactHandler(source, routeMethod, level);
  handlerCounts[mode] += 1;
}

export function unregisterHandler(id: string) {
  for (const mode of HANDLER_MODES) {
    const removedCount = removeHandler(id, roots[mode]);
    if (removedCount > 0) {
      handlerCounts[mode] -= removedCount;
      return;
    }
  }
}

/** Collects the handlers of `mode` matching `path` under each of `methods`, in order, then under `any`. */
export function getMultiHandlers(
  methods: readonly string[],
  path: string[],
  mode: HandlerMode,
): HandlerResult[] {
  const source = roots[mode];
  const search: HandlerSearch = {
    path,
    result: [],
    parameters: {},
    parameterCount: 0,
    multi: true,
  };
  for (const method of methods) {
    findForMethod(source, method, search);
  }
  findForMethod(source, ANY_METHOD, search);
  return search.result;
}

export function hasHandlers(mode: HandlerMode): boolean {
  return handlerCounts[mode] !== 0;
}

export function findRouteHandler(
  mode: "handler" | "websocket",
  method: string,
  path: string[],
  exactPath: string,
): HandlerLookupResult {
  return getHandler(method, path, roots[mode], exactPath);
}
