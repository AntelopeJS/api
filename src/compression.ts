import { gzip, gzipSync } from "node:zlib";
import { promisify } from "node:util";
import { buffer } from "node:stream/consumers";
import type { HTTPResult } from "@antelopejs/interface-api";
import type { OutgoingHttpHeaders, ServerResponse } from "node:http";

import type { Awaitable } from "./thenable";

const MIN_COMPRESSED_BYTES = 1024;
const MAX_IN_PLACE_BYTES = 4096;
const GZIP_OPTIONS = { level: 4 };
const COMPRESSIBLE_TYPE =
  /^(?:application|text)\/(?:(?:[\w.-]+\+)?json|(?:x-)?javascript)\s*(?:;|$)/i;
const WEAK_TAG_PREFIX = "W/";
const NO_CONTENT_STATUS = 204;
const PARTIAL_CONTENT_STATUS = 206;
const NOT_MODIFIED_STATUS = 304;
const SERVER_ERROR_STATUS = 500;
const UNCOMPRESSED_STATUSES = new Set([
  NO_CONTENT_STATUS,
  PARTIAL_CONTENT_STATUS,
  SERVER_ERROR_STATUS,
]);

const gzipAsync = promisify(gzip);

function ownHeaderName(response: HTTPResult, name: string): string | undefined {
  return Object.keys(response.peekHeaders() ?? {}).find(
    (own) => own.toLowerCase() === name.toLowerCase(),
  );
}

/** The value `name` is sent with: a header of the result wins over the same one set on `res`. */
function headerOf(
  response: HTTPResult,
  res: ServerResponse,
  name: string,
): string | undefined {
  const own = ownHeaderName(response, name);
  const value =
    own === undefined ? res.getHeader(name) : response.peekHeaders()?.[own];
  return value === undefined ? undefined : String(value);
}

function replaceHeader(
  response: HTTPResult,
  name: string,
  value: string,
): void {
  response.addHeader(ownHeaderName(response, name) ?? name, value);
}

function addVary(response: HTTPResult, res: ServerResponse): void {
  const vary = headerOf(response, res, "Vary");
  const names = vary?.split(",").map((name) => name.trim().toLowerCase()) ?? [];
  if (names.includes("*") || names.includes("accept-encoding")) {
    return;
  }
  replaceHeader(
    response,
    "Vary",
    vary ? `${vary}, Accept-Encoding` : "Accept-Encoding",
  );
}

function weakTag(tag: string): string {
  return tag.startsWith(WEAK_TAG_PREFIX) ? tag : `${WEAK_TAG_PREFIX}${tag}`;
}

/**
 * Gives a 304 the `Vary` of the 200 it stands for, and its weak tag when that
 * is the one the client holds.
 */
function alignNotModified(response: HTTPResult, res: ServerResponse): void {
  addVary(response, res);
  const tag = headerOf(response, res, "ETag");
  if (tag && res.req.headers["if-none-match"]?.includes(weakTag(tag))) {
    replaceHeader(response, "ETag", weakTag(tag));
  }
}

function writeStreamOf(response: HTTPResult) {
  return response.getWriteStream(
    response.getContentType(),
    response.getStatus(),
  );
}

/** The size of a body known in full: a stream still being written has none. */
function completeBodySize(response: HTTPResult): number {
  if (!response.isStream()) {
    return Buffer.byteLength(response.getBody());
  }
  const stream = writeStreamOf(response);
  return stream.writableEnded && !stream.destroyed ? stream.readableLength : 0;
}

function isCompressible(response: HTTPResult, res: ServerResponse): boolean {
  const status = response.getStatus();
  return (
    status >= 200 &&
    !UNCOMPRESSED_STATUSES.has(status) &&
    COMPRESSIBLE_TYPE.test(response.getContentType()) &&
    headerOf(response, res, "Transfer-Encoding") === undefined &&
    headerOf(response, res, "Trailer") === undefined &&
    completeBodySize(response) > MIN_COMPRESSED_BYTES
  );
}

function acceptsGzip(acceptEncoding = ""): boolean {
  const weights = new Map(
    acceptEncoding.split(",").map((entry): [string, number] => {
      const [coding, ...parameters] = entry
        .split(";")
        .map((part) => part.trim().toLowerCase());
      const weight = parameters.find((part) => part.startsWith("q="));
      return [coding, weight === undefined ? 1 : Number(weight.slice(2))];
    }),
  );
  return (weights.get("gzip") ?? weights.get("*") ?? 0) > 0;
}

/**
 * Whether `response` goes out through {@link sendGzip}: a JSON or script body
 * over 1 KB, complete and not encoded yet, for a client that accepts gzip.
 * Marks the answers that depend on `Accept-Encoding` with `Vary`, for every
 * client.
 *
 * A 500 stays as it is, because only `HTTPResult.sendResponse` logs it.
 */
export function negotiateGzip(
  response: HTTPResult,
  res: ServerResponse,
): boolean {
  if (headerOf(response, res, "Content-Encoding") !== undefined) {
    return false;
  }
  if (response.getStatus() === NOT_MODIFIED_STATUS) {
    alignNotModified(response, res);
    return false;
  }
  if (!isCompressible(response, res)) {
    return false;
  }
  addVary(response, res);
  return acceptsGzip(res.req.headers["accept-encoding"]?.toString());
}

function gzipHeaders(
  response: HTTPResult,
  res: ServerResponse,
): OutgoingHttpHeaders {
  const headers: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(response.peekHeaders() ?? {})) {
    headers[name.toLowerCase()] = value;
  }
  delete headers["content-length"];
  res.removeHeader("Content-Length");
  const tag = headerOf(response, res, "ETag");
  if (tag) {
    headers.etag = weakTag(tag);
  }
  headers["content-type"] = response.getContentType();
  headers["content-encoding"] = "gzip";
  return headers;
}

/**
 * Compresses a small body in place, which takes the main thread less time
 * than a round trip to the thread pool, and a larger one on the pool.
 */
function compress(body: string | Buffer): Awaitable<Buffer> {
  return Buffer.byteLength(body) <= MAX_IN_PLACE_BYTES
    ? gzipSync(body, GZIP_OPTIONS)
    : gzipAsync(body, GZIP_OPTIONS);
}

/**
 * Sends `response` compressed. The status and headers are read before the
 * first `await`: a handler may return one `HTTPResult` for several requests,
 * and the next one writes its own CORS headers on it.
 */
export async function sendGzip(
  isHeadRequest: boolean,
  response: HTTPResult,
  res: ServerResponse,
): Promise<void> {
  const status = response.getStatus();
  const headers = gzipHeaders(response, res);
  if (isHeadRequest) {
    res.writeHead(status, headers).end();
    return;
  }
  const body = await compress(
    response.isStream()
      ? await buffer(writeStreamOf(response))
      : response.getBody(),
  );
  headers["content-length"] = body.length;
  res.writeHead(status, headers).end(body);
}
