import {
  type AllowedOrigin,
  Context,
  Controller,
  type CorsConfig,
  HandlerPriority,
  HTTPResult,
  Prefix,
  type RequestContext,
} from "@antelopejs/interface-api";

import { isDevMode } from "../dev-mode";
import { getConfig } from "../module-config";

type RequestHeaderValue = string | string[] | undefined;

const DEFAULT_ALLOWED_METHODS = "GET,HEAD,PUT,PATCH,POST,DELETE";
const FALSE_ORIGIN = "false";
const CREDENTIALS_ENABLED_VALUE = "true";
const NO_BODY_LENGTH = "0";
const DEFAULT_CREDENTIALS = true;
const DEFAULT_MAX_AGE_SECONDS = 600;
const LOOPBACK_PROTOCOLS = ["http:", "https:"];
const LOOPBACK_HOSTNAMES = ["localhost", "127.0.0.1", "::1", "[::1]"];
const DEV_FALLBACK_CORS_CONFIG: CorsConfig = {};
const PREFLIGHT_METHOD = "OPTIONS";
const PREFLIGHT_REQUEST_METHOD_HEADER = "access-control-request-method";
const VARY_ORIGIN = "Origin";
const VARY_ORIGIN_AND_REQUEST_HEADERS =
  "Origin, Access-Control-Request-Headers";

function isString(value: AllowedOrigin | undefined): value is string {
  return typeof value === "string" || value instanceof String;
}

function toHeaderValue(value: RequestHeaderValue): string {
  if (Array.isArray(value)) {
    return value.join(",");
  }

  return value ?? "";
}

function isOriginAllowed(
  origin: string,
  allowedOrigin?: AllowedOrigin,
): boolean {
  if (Array.isArray(allowedOrigin)) {
    return allowedOrigin.some((item) => isOriginAllowed(origin, item));
  }

  if (isString(allowedOrigin)) {
    return origin === allowedOrigin;
  }

  if (allowedOrigin instanceof RegExp) {
    return origin.search(allowedOrigin) !== -1;
  }

  return Boolean(allowedOrigin);
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.origin !== origin) {
      return false;
    }

    return (
      LOOPBACK_PROTOCOLS.includes(url.protocol) &&
      LOOPBACK_HOSTNAMES.includes(url.hostname)
    );
  } catch {
    return false;
  }
}

function isPreflightRequest(requestContext: RequestContext): boolean {
  return (
    requestContext.rawRequest.method === PREFLIGHT_METHOD &&
    requestContext.rawRequest.headers[PREFLIGHT_REQUEST_METHOD_HEADER] !==
      undefined
  );
}

function isRequestOriginAllowed(origin: string, cors: CorsConfig): boolean {
  if (isOriginAllowed(origin, cors.allowedOrigins)) {
    return true;
  }

  return isDevMode() && isLoopbackOrigin(origin);
}

function resolveCorsConfig(): CorsConfig | undefined {
  const cors = getConfig().cors;
  if (cors) {
    return cors;
  }

  return isDevMode() ? DEV_FALLBACK_CORS_CONFIG : undefined;
}

function isOwnOrigin(origin: string, url: URL): boolean {
  if (origin === `https://${url.host}`) {
    return true;
  }
  if (url.protocol === "ws:" && origin === `http://${url.host}`) {
    return true;
  }

  const publicUrl = URL.parse(getConfig().publicBaseUrl ?? "");
  return (
    publicUrl !== null && origin === `${publicUrl.protocol}//${publicUrl.host}`
  );
}

/**
 * Answers 403 to a WebSocket upgrade from an origin that is neither allowed by
 * CORS nor the server's own, which is the requested host or `publicBaseUrl`,
 * and returns whether it did. A `ws:` server accepts its host under `https:`
 * too, since a proxy in front of it may end TLS. A request without an origin
 * does not come from a page, and passes.
 */
export function refuseOrigin(requestContext: RequestContext): boolean {
  const { origin } = requestContext.rawRequest.headers;
  if (
    !origin ||
    isOwnOrigin(origin, requestContext.url) ||
    isRequestOriginAllowed(origin, resolveCorsConfig() ?? {})
  ) {
    return false;
  }

  requestContext.response = new HTTPResult(403, "Origin not allowed");
  return true;
}

function isCredentialsEnabled(cors: CorsConfig): boolean {
  return cors.credentials ?? DEFAULT_CREDENTIALS;
}

function addCredentialsHeader(response: HTTPResult, cors: CorsConfig): void {
  if (isCredentialsEnabled(cors)) {
    response.addHeader(
      "Access-Control-Allow-Credentials",
      CREDENTIALS_ENABLED_VALUE,
    );
  }
}

function hasStaticAllowedHeaders(cors: CorsConfig): boolean {
  return Boolean(cors.allowedHeaders && cors.allowedHeaders.length > 0);
}

function resolveAllowedHeaders(
  cors: CorsConfig,
  requestContext: RequestContext,
): string {
  const { allowedHeaders } = cors;
  if (allowedHeaders && allowedHeaders.length > 0) {
    return allowedHeaders.join(",");
  }

  return toHeaderValue(
    requestContext.rawRequest.headers["access-control-request-headers"],
  );
}

function addPreflightHeaders(
  response: HTTPResult,
  requestContext: RequestContext,
  allowedOriginHeader: string,
  cors: CorsConfig,
): void {
  const allowedMethods =
    cors.allowedMethods?.join(",") ?? DEFAULT_ALLOWED_METHODS;

  response.addHeader("Access-Control-Allow-Origin", allowedOriginHeader);
  response.addHeader(
    "Vary",
    hasStaticAllowedHeaders(cors)
      ? VARY_ORIGIN
      : VARY_ORIGIN_AND_REQUEST_HEADERS,
  );
  response.addHeader("Access-Control-Allow-Methods", allowedMethods);
  addCredentialsHeader(response, cors);
  response.addHeader(
    "Access-Control-Allow-Headers",
    resolveAllowedHeaders(cors, requestContext),
  );

  response.addHeader(
    "Access-Control-Max-Age",
    String(cors.maxAge ?? DEFAULT_MAX_AGE_SECONDS),
  );
  response.addHeader("Content-Length", NO_BODY_LENGTH);
}

function addStandardCorsHeaders(
  requestContext: RequestContext,
  allowedOriginHeader: string,
  cors: CorsConfig,
): void {
  requestContext.response.addHeader(
    "Access-Control-Allow-Origin",
    allowedOriginHeader,
  );
  requestContext.response.addHeader("Vary", VARY_ORIGIN);
  addCredentialsHeader(requestContext.response, cors);
}

/**
 * Adds the CORS headers to the response, and returns the whole response
 * for a preflight request.
 */
export function applyCors(
  requestContext: RequestContext,
): HTTPResult | undefined {
  const cors = resolveCorsConfig();

  if (!cors) {
    return undefined;
  }

  const requestOrigin = requestContext.rawRequest.headers.origin;
  const isAllowed = requestOrigin
    ? isRequestOriginAllowed(requestOrigin, cors)
    : false;
  const allowedOriginHeader =
    isAllowed && requestOrigin ? requestOrigin : FALSE_ORIGIN;

  if (isPreflightRequest(requestContext)) {
    const response = new HTTPResult(204, null);
    addPreflightHeaders(response, requestContext, allowedOriginHeader, cors);
    return response;
  }

  addStandardCorsHeaders(requestContext, allowedOriginHeader, cors);
  return undefined;
}

export class Cors extends Controller("") {
  @Prefix("any", "/", HandlerPriority.HIGHEST)
  cors(@Context() requestContext: RequestContext): HTTPResult | undefined {
    return applyCors(requestContext);
  }
}
