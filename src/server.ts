import { Socket } from "node:net";
import type stream from "node:stream";
import { type WebSocket, WebSocketServer } from "ws";
import { type IncomingMessage, ServerResponse } from "node:http";
import { HTTPResult, IsHTTPResult } from "@antelopejs/interface-api";

import { gateResponse } from "./startup-gate";
import { getConfig } from "./module-config";
import { describeRequest, HttpRequests } from "./diagnostics";
import { applyCors, refuseOrigin } from "./middlewares/cors";
import { negotiateGzip, sendGzip } from "./compression";
import * as failure from "./request-failure";
import { type Awaitable, continueWith, pendingOf } from "./thenable";
import type {
  RequestContext,
  RouteCallback,
  RouteResult,
} from "./request-context";
import {
  findRouteHandler,
  getMultiHandlers,
  type HandlerResult,
  hasHandlers,
} from "./route-table";
import {
  isRouteCallback,
  matchedRouteOf,
  type SelectedRoute,
  selectRoute,
} from "./route-selection";

export type {
  RequestContext,
  RouteCallback,
  RouteResult,
} from "./request-context";
export { registerHandler, unregisterHandler } from "./route-table";

function handleResult(
  isHeadRequest: boolean,
  response: HTTPResult,
  res: ServerResponse,
) {
  if (isHeadRequest) {
    response.sendHeadResponse(res);
  } else {
    response.sendResponse(res);
  }
}

function sendNegotiated(
  isHeadRequest: boolean,
  response: HTTPResult,
  res: ServerResponse,
): Awaitable<void> {
  if (getConfig().compression !== false && negotiateGzip(response, res)) {
    return sendGzip(isHeadRequest, response, res);
  }
  failure.failOnStreamError(response, res);
  failure.destroyStreamOnClose(response, res);
  handleResult(isHeadRequest, response, res);
}

function hasMessage(
  error: RequestContext["error"],
): error is { message: RequestContext["error"] } {
  return typeof error === "object" && error !== null && "message" in error;
}

function isText(value: RequestContext["error"]): value is string {
  return typeof value === "string";
}

/**
 * The 500 answer for a thrown value: a thrown `HTTPResult` as is, else the
 * value's `message` (or the value itself) as text when it is a string or
 * `undefined`, and as its JSON text otherwise.
 */
function errorResponse(error: RequestContext["error"]): HTTPResult {
  const value = hasMessage(error) ? (error.message ?? error) : error;
  if (IsHTTPResult(value)) {
    return value;
  }
  if (value === undefined || isText(value)) {
    return new HTTPResult(500, value);
  }
  return new HTTPResult(500, JSON.stringify(value), "application/json");
}

function copyHeaders(source: HTTPResult, target: HTTPResult) {
  if (source === target) {
    return;
  }
  for (const [name, value] of Object.entries(source.peekHeaders() ?? {})) {
    target.addHeader(name, value);
  }
}

function replaceResponse(
  requestContext: RequestContext,
  result: RouteResult,
  status: number,
) {
  const previousResponse = requestContext.response;
  const response = IsHTTPResult(result)
    ? result
    : new HTTPResult(status, result === undefined ? undefined : result);
  copyHeaders(previousResponse, response);
  if (previousResponse !== response) {
    failure.abandonStream(previousResponse);
  }
  requestContext.response = response;
}

function setHandlerResponse(
  requestContext: RequestContext,
  result: RouteResult,
) {
  if (IsHTTPResult(result)) {
    replaceResponse(requestContext, result, 200);
    return;
  }
  if (requestContext.response.isStream()) {
    return;
  }
  requestContext.response.setBody(result === undefined ? undefined : result);
  requestContext.response.setStatus(200);
}

function cloneResponse(response: HTTPResult) {
  const snapshot = new HTTPResult(
    response.getStatus(),
    response.getBody(),
    response.getContentType(),
  );
  copyHeaders(response, snapshot);
  return snapshot;
}

function decodeParameter(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Decodes the parameters of a match in place. Matching reads the segments as
 * sent, so an encoded `/` stays inside its parameter. A malformed escape
 * leaves its value as sent.
 */
function decodeParameters(
  parameters: HandlerResult["parameters"],
): HandlerResult["parameters"] {
  for (const [name, value] of Object.entries(parameters)) {
    if (value.includes("%")) {
      parameters[name] = decodeParameter(value);
    }
  }
  return parameters;
}

function executeHandler(
  handler: HandlerResult | RouteCallback,
  requestContext: RequestContext,
) {
  if (isRouteCallback(handler)) {
    return handler(requestContext);
  }
  requestContext.routeParameters = decodeParameters(handler.parameters);
  return handler.handler(requestContext);
}

function executePriorityHandlers(
  handlers: HandlerResult[],
  requestContext: RequestContext,
  startIndex = 0,
): Awaitable<RouteResult> {
  if (startIndex === 0 && handlers.length > 1) {
    handlers.sort((a, b) => a.priority - b.priority);
  }
  for (let index = startIndex; index < handlers.length; index += 1) {
    const { handler, parameters } = handlers[index];
    requestContext.routeParameters = decodeParameters(parameters);
    const result = handler(requestContext);
    const pending = pendingOf(result);
    if (pending) {
      return pending.then((resolved) =>
        resolved
          ? resolved
          : executePriorityHandlers(handlers, requestContext, index + 1),
      );
    }
    if (result) {
      return result;
    }
  }
  return undefined;
}

function executeMiddleware(
  mode: "prefix" | "postfix",
  methods: readonly string[],
  path: string[],
  requestContext: RequestContext,
): Awaitable<RouteResult> {
  if (!hasHandlers(mode)) {
    return undefined;
  }
  const handlers = getMultiHandlers(methods, path, mode);
  if (handlers.length === 0) {
    return undefined;
  }
  return executePriorityHandlers(handlers, requestContext);
}

function runMonitors(
  monitors: HandlerResult[],
  monitorContext: RequestContext,
  startIndex = 0,
): Awaitable<void> {
  if (startIndex === 0 && monitors.length > 1) {
    monitors.sort((a, b) => a.priority - b.priority);
  }
  for (let index = startIndex; index < monitors.length; index += 1) {
    const { handler, parameters } = monitors[index];
    monitorContext.routeParameters = decodeParameters(parameters);
    try {
      const result = handler(monitorContext);
      const pending = pendingOf(result);
      if (pending) {
        return pending.then(
          () => runMonitors(monitors, monitorContext, index + 1),
          (error: unknown) => {
            console.error(error);
            return runMonitors(monitors, monitorContext, index + 1);
          },
        );
      }
    } catch (error) {
      console.error(error);
    }
  }
}

function executeMonitors(
  methods: readonly string[],
  path: string[],
  requestContext: RequestContext,
): Awaitable<void> {
  if (!hasHandlers("monitor")) {
    return;
  }
  const monitors = getMultiHandlers(methods, path, "monitor");
  if (monitors.length === 0) {
    return;
  }
  const monitorContext: RequestContext = {
    ...requestContext,
    routeParameters: {},
    response: cloneResponse(requestContext.response),
  };
  return runMonitors(monitors, monitorContext);
}

function setMiddlewareResponse(
  requestContext: RequestContext,
  result: RouteResult,
): void {
  if (!result) {
    return;
  }
  if (IsHTTPResult(result) || requestContext.response.isStream()) {
    replaceResponse(requestContext, result, 200);
    return;
  }
  requestContext.response.setBody(result === undefined ? undefined : result);
  requestContext.response.setStatus(200);
}

function executePostfix(
  methods: readonly string[],
  path: string[],
  requestContext: RequestContext,
): Awaitable<void> {
  const execution = executeMiddleware("postfix", methods, path, requestContext);
  return continueWith(execution, (result) => {
    setMiddlewareResponse(requestContext, result);
  });
}

function executeHandlerAndPostfix(
  handler: HandlerResult | RouteCallback,
  methods: readonly string[],
  path: string[],
  requestContext: RequestContext,
): Awaitable<void> {
  const execution = executeHandler(handler, requestContext);
  return continueWith(execution, (result) => {
    setHandlerResponse(requestContext, result);
    return executePostfix(methods, path, requestContext);
  });
}

function executeRequest(
  route: SelectedRoute,
  path: string[],
  requestContext: RequestContext,
): Awaitable<void> {
  const { method, handler: selectedHandler, methods } = route;
  if (!selectedHandler) {
    requestContext.response.setBody("Not Found");
    requestContext.response.setStatus(404);
  }
  if (!selectedHandler && method !== "options") {
    return;
  }
  const prefixExecution = executeMiddleware(
    "prefix",
    methods,
    path,
    requestContext,
  );
  return continueWith(prefixExecution, (prefixResult) => {
    setMiddlewareResponse(requestContext, prefixResult);
    if (prefixResult || !selectedHandler) {
      return;
    }
    return executeHandlerAndPostfix(
      selectedHandler,
      methods,
      path,
      requestContext,
    );
  });
}

function completeRequest(
  didFail: boolean,
  error: RequestContext["error"],
  route: SelectedRoute,
  path: string[],
  requestContext: RequestContext,
): Awaitable<void> {
  if (didFail) {
    replaceResponse(requestContext, errorResponse(error), 500);
  }
  requestContext.error = error;
  const monitorExecution = executeMonitors(route.methods, path, requestContext);
  return continueWith(monitorExecution, () =>
    sendNegotiated(
      route.method === "head",
      requestContext.response,
      requestContext.rawResponse,
    ),
  );
}

/**
 * Answers a request the startup gate holds back. CORS goes first, so a
 * browser can complete its preflight and read the 503. No route,
 * middleware or monitor runs: modules may not be ready for them.
 */
function answerFromGate(requestContext: RequestContext): boolean {
  const gated = gateResponse(requestContext);
  if (!gated) {
    return false;
  }
  replaceResponse(requestContext, applyCors(requestContext) ?? gated, 200);
  return true;
}

function processRequest(
  req: IncomingMessage,
  res: ServerResponse,
  protocol: "http" | "https",
): Awaitable<void> {
  const url = failure.requestUrl(req, protocol);
  if (!url) {
    return handleResult(req.method === "HEAD", failure.badRequest(), res);
  }
  const requestContext: RequestContext = {
    rawRequest: req,
    rawResponse: res,
    url,
    routeParameters: {},
    response: new HTTPResult(),
  };
  if (answerFromGate(requestContext)) {
    return handleResult(
      req.method === "HEAD",
      requestContext.response,
      requestContext.rawResponse,
    );
  }
  const path = url.pathname.split("/").filter((part) => part);
  const method = req.method?.toLowerCase() || "get";

  const route = selectRoute(method, path, url.pathname);
  requestContext.matchedRoute = matchedRouteOf(route.handler);

  try {
    const execution = HttpRequests.hasSubscribers
      ? HttpRequests.tracePromise(
          async () => executeRequest(route, path, requestContext),
          describeRequest(requestContext),
        )
      : executeRequest(route, path, requestContext);
    const pending = pendingOf(execution);
    if (pending) {
      return pending.then(
        () => completeRequest(false, undefined, route, path, requestContext),
        (error: unknown) =>
          completeRequest(true, error, route, path, requestContext),
      );
    }
  } catch (error) {
    return completeRequest(true, error, route, path, requestContext);
  }
  return completeRequest(false, undefined, route, path, requestContext);
}

/**
 * Answers `req`. Never throws and never rejects: an answer that fails to go
 * out ends this request only, through {@link failure.failResponse}.
 */
export function requestListener(
  req: IncomingMessage,
  res: ServerResponse,
  protocol: "http" | "https",
): Awaitable<void> {
  try {
    const pending = pendingOf(processRequest(req, res, protocol));
    return pending?.catch((error: unknown) => failure.failResponse(res, error));
  } catch (error) {
    failure.failResponse(res, error);
  }
}

const wss = new WebSocketServer({ noServer: true });
const upgrader = (req: IncomingMessage, socket: stream.Duplex, head: Buffer) =>
  new Promise<WebSocket>((resolve) =>
    wss.handleUpgrade(req, socket, head, resolve),
  );

/**
 * Answers an upgrade request with `response` instead of switching protocols,
 * then closes the socket once the answer is flushed, so the client reads the
 * status and body rather than a dropped connection.
 */
function refuseUpgrade(
  response: HTTPResult,
  res: ServerResponse,
  socket: stream.Duplex,
): void {
  if (!(socket instanceof Socket)) {
    socket.destroy();
    return;
  }
  socket.on("error", () => socket.destroy());
  res.assignSocket(socket);
  res.shouldKeepAlive = false;
  res.on("finish", () => socket.destroy());
  handleResult(false, response, res);
}

/**
 * Answers an upgrade request. Never rejects: a failure ends this connection
 * only, through {@link failure.failResponse}, and closes `socket` when no answer
 * holds it.
 */
export async function upgradeListener(
  req: IncomingMessage,
  socket: stream.Duplex,
  head: Buffer,
  protocol: "ws" | "wss",
) {
  const res = new ServerResponse(req);
  await failure.failUpgradeOnError(
    processUpgrade(req, socket, head, protocol, res),
    res,
    socket,
  );
}

async function processUpgrade(
  req: IncomingMessage,
  socket: stream.Duplex,
  head: Buffer,
  protocol: "ws" | "wss",
  res: ServerResponse,
) {
  const url = failure.requestUrl(req, protocol);
  if (!url) {
    refuseUpgrade(failure.badRequest(), res, socket);
    return;
  }
  const requestContext: RequestContext = {
    rawRequest: req,
    rawResponse: res,
    url,
    routeParameters: {},
    response: new HTTPResult(404, "Not Found"),
  };

  if (answerFromGate(requestContext) || refuseOrigin(requestContext)) {
    refuseUpgrade(requestContext.response, res, socket);
    return;
  }
  const path = url.pathname.split("/").filter((part) => part);
  const method = req.method?.toLowerCase() || "get";
  let requestError: unknown;
  let hasUpgradedConnection = false;
  let mustSendResponse = false;
  let mustDestroySocket = false;

  try {
    const handler = findRouteHandler("websocket", method, path, url.pathname);
    if (!handler || Array.isArray(handler)) {
      mustSendResponse = true;
      mustDestroySocket = true;
    } else {
      requestContext.matchedRoute = matchedRouteOf(handler);
      const prefixExecution = executeMiddleware(
        "prefix",
        [method],
        path,
        requestContext,
      );
      const prefixResult = prefixExecution
        ? await Promise.resolve(prefixExecution)
        : undefined;
      if (prefixResult) {
        setMiddlewareResponse(requestContext, prefixResult);
        mustSendResponse = true;
        mustDestroySocket = true;
      } else {
        requestContext.connection = await upgrader(req, socket, head);
        hasUpgradedConnection = true;
        await executeHandler(handler, requestContext);
      }
    }
  } catch (error: unknown) {
    requestError = error;
    mustDestroySocket = true;
    if (!hasUpgradedConnection) {
      replaceResponse(requestContext, errorResponse(error), 500);
      mustSendResponse = true;
    }
  } finally {
    requestContext.error = requestError;
    const monitorExecution = executeMonitors([method], path, requestContext);
    if (monitorExecution) {
      await monitorExecution;
    }
    if (mustSendResponse) {
      refuseUpgrade(requestContext.response, res, socket);
    } else if (mustDestroySocket) {
      socket.destroy();
    }
  }
}
