import { HandlerPriority } from "@antelopejs/interface-api";

import type { RouteCallback } from "./request-context";
import { canonicalSegment } from "./request-path";
import {
  compileDynamicRoute,
  type HandlerResult,
  type IndexedRouteCallback,
  RouteLevel,
} from "./route-level";
import { findHandlers, type HandlerSearch, isSettled } from "./route-search";

export type { HandlerResult } from "./route-level";

export type HandlerMode =
  | "handler"
  | "prefix"
  | "postfix"
  | "monitor"
  | "websocket";

type MethodTable = Map<string, RouteLevel>;

const ANY_METHOD = "any";

function partsOf(location: string): string[] {
  return location.split("/").filter((part) => part);
}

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

/** Where an id is registered. */
interface Placement {
  mode: HandlerMode;
  method: string;
  location: string;
}

const placements = new Map<string, Placement[]>();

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

function singleSearch(path: string[], exactPath: string): HandlerSearch {
  return {
    path,
    result: [],
    parameters: {},
    parameterCount: 0,
    multi: false,
    exactPath,
  };
}

function getHandler(
  method: string,
  path: string[],
  source: MethodTable,
  exactPath: string,
): HandlerLookupResult {
  const search = singleSearch(path, exactPath);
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

interface Branch {
  child: RouteLevel;
  /** What the location holds after `child`. */
  rest: string[];
  detach: () => void;
}

/** The branch of `level` the location `parts` was registered through. */
function branchOf(level: RouteLevel, parts: string[]): Branch | undefined {
  const [part, ...rest] = parts;
  if (part.startsWith("::")) {
    const suffix = rest.map(canonicalSegment).join("/");
    const catchAll = level.catchAllRoutes.find(
      (route) =>
        route.paramName === part.slice(2) && route.suffix.join("/") === suffix,
    );
    return (
      catchAll && {
        child: catchAll.level,
        rest: [],
        detach: () => {
          level.catchAllRoutes.splice(
            level.catchAllRoutes.indexOf(catchAll),
            1,
          );
        },
      }
    );
  }

  const route = level.dynamicRoutes.get(part);
  if (route) {
    return {
      child: route.sub,
      rest,
      detach: () => {
        level.dynamicRoutes.delete(part);
        level.dynamicRouteList.splice(level.dynamicRouteList.indexOf(route), 1);
      },
    };
  }

  const segment = canonicalSegment(part);
  const child = level.staticRoutes.get(segment);
  return (
    child && { child, rest, detach: () => level.staticRoutes.delete(segment) }
  );
}

/**
 * Removes the handlers `id` has at the location `parts` and the nodes their
 * removal leaves empty, so sibling parameters are tried in the order of the
 * routes registered now.
 */
function removeHandlers(
  id: string,
  level: RouteLevel,
  parts: string[],
  source: MethodTable,
  method: string,
): number {
  if (parts.length === 0) {
    const removed = level.handlers.filter((handler) => handler.id === id);
    level.handlers = level.handlers.filter((handler) => handler.id !== id);
    updateExactHandler(source, method, level, removed[0]?.exactPath);
    return removed.length;
  }

  const branch = branchOf(level, parts);
  if (!branch) {
    return 0;
  }
  const { child, rest, detach } = branch;
  const removedCount = removeHandlers(id, child, rest, source, method);
  if (isEmptyLevel(child)) {
    detach();
  }
  return removedCount;
}

/**
 * What two spellings of one location share. A part with a parameter keeps its
 * spelling, as its node does, behind a `/` that no other part starts with.
 */
function locationKey(location: string): string {
  return partsOf(location)
    .map((part) => (part.includes(":") ? `/${part}` : canonicalSegment(part)))
    .join("/");
}

function rememberPlacement(id: string, placement: Placement): void {
  const known = placements.get(id);
  if (!known) {
    placements.set(id, [placement]);
    return;
  }
  const key = locationKey(placement.location);
  const isKnown = known.some(
    ({ mode, method, location }) =>
      mode === placement.mode &&
      method === placement.method &&
      locationKey(location) === key,
  );
  if (!isKnown) {
    known.push(placement);
  }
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
  const parts = partsOf(location);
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

      const suffixParts = parts.slice(i + 1);
      for (const suffixPart of suffixParts) {
        if (suffixPart.indexOf(":") >= 0) {
          throw new Error("Dynamic segments after catch-all are not supported");
        }
      }
      const suffix = suffixParts.map(canonicalSegment);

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
      const segment = canonicalSegment(part);
      let staticLevel = level.staticRoutes.get(segment);
      if (!staticLevel) {
        staticLevel = new RouteLevel();
        level.staticRoutes.set(segment, staticLevel);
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
    identifiableHandler.exactPath = `/${parts.map(canonicalSegment).join("/")}`;
  }
  level.handlers.push(identifiableHandler);
  updateExactHandler(source, routeMethod, level);
  rememberPlacement(id, { mode, method: routeMethod, location });
  handlerCounts[mode] += 1;
}

/** Removes the handlers registered under `id` at one location, the earliest one when it has several. */
export function unregisterHandler(id: string) {
  const known = placements.get(id);
  const placement = known?.shift();
  if (!known || !placement) {
    return;
  }
  if (known.length === 0) {
    placements.delete(id);
  }

  const { mode, method, location } = placement;
  const source = roots[mode];
  const level = source.get(method);
  if (!level) {
    return;
  }
  handlerCounts[mode] -= removeHandlers(
    id,
    level,
    partsOf(location),
    source,
    method,
  );
  if (isEmptyLevel(level)) {
    source.delete(method);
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

/** The handler registered for HEAD itself, not one registered for any method. */
export function findHeadHandler(
  path: string[],
  exactPath: string,
): HandlerLookupResult {
  return findForMethod(roots.handler, "head", singleSearch(path, exactPath));
}

export function findRouteHandler(
  mode: "handler" | "websocket",
  method: string,
  path: string[],
  exactPath: string,
): HandlerLookupResult {
  return getHandler(method, path, roots[mode], exactPath);
}
