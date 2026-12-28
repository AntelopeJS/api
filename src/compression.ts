import { gzip, gzipSync } from "node:zlib";
import { buffer } from "node:stream/consumers";
import type { HTTPResult } from "@antelopejs/interface-api";
import type { OutgoingHttpHeaders, ServerResponse } from "node:http";

import type { Awaitable } from "./thenable";

/** A body up to this size is sent whole and as it is. */
export const MIN_NEGOTIATED_BYTES = 1024;
const MAX_MAIN_THREAD_GZIP_BYTES = 4096;
const GZIP_OPTIONS = { level: 4 };
const COMPRESSIBLE_TYPE =
  /^(?:application|text)\/(?:(?:[\w.-]+\+)?json|(?:x-)?javascript)\s*(?:;|$)/i;
const WEAK_TAG_PREFIX = "W/";
const NO_CONTENT_STATUS = 204;
const PARTIAL_CONTENT_STATUS = 206;
const NOT_MODIFIED_STATUS = 304;
const LOGGED_ERROR_STATUS = 500;
const UNCOMPRESSED_STATUSES = new Set([
  NO_CONTENT_STATUS,
  PARTIAL_CONTENT_STATUS,
  LOGGED_ERROR_STATUS,
]);

/** How long the thread pool may complete no compression before it counts as stalled. */
const STALL_MS = 25;
/** What the pool compresses in a millisecond at the very least, for a large body to get its time. */
const MIN_POOL_BYTES_PER_MS = 20_000;

/** The compressions the thread pool has completed. */
let completedCount = 0;
/** `completedCount` when the pool last stalled: the pool is stalled until the count moves on. */
let stalledAtCount: number | undefined;

function ownHeaderName(response: HTTPResult, name: string): string | undefined {
  return Object.keys(response.peekHeaders() ?? {}).find(
    (own) => own.toLowerCase() === name.toLowerCase(),
  );
}

export function headerOf(
  response: HTTPResult,
  res: ServerResponse | undefined,
  name: string,
): string | undefined {
  const own = ownHeaderName(response, name);
  const value =
    own === undefined ? res?.getHeader(name) : response.peekHeaders()?.[own];
  return value === undefined ? undefined : String(value);
}

function replaceHeader(
  response: HTTPResult,
  name: string,
  value: string,
): void {
  response.addHeader(ownHeaderName(response, name) ?? name, value);
}

/** Adds the header names of the list `added` that the `Vary` of `response`, else of `res`, does not hold. */
export function addVary(
  response: HTTPResult,
  added: string,
  res?: ServerResponse,
): void {
  const vary = headerOf(response, res, "Vary");
  const held = vary?.split(",").map((name) => name.trim().toLowerCase()) ?? [];
  const missing = added
    .split(",")
    .map((name) => name.trim())
    .filter((name) => !held.includes(name.toLowerCase()));
  if (held.includes("*") || missing.length === 0) {
    return;
  }
  replaceHeader(
    response,
    "Vary",
    vary ? `${vary}, ${missing.join(", ")}` : missing.join(", "),
  );
}

function weakTag(tag: string): string {
  return tag.startsWith(WEAK_TAG_PREFIX) ? tag : `${WEAK_TAG_PREFIX}${tag}`;
}

function alignNotModified(response: HTTPResult, res: ServerResponse): void {
  addVary(response, "Accept-Encoding", res);
  const tag = headerOf(response, res, "ETag");
  if (tag && res.req.headers["if-none-match"]?.includes(weakTag(tag))) {
    replaceHeader(response, "ETag", weakTag(tag));
  }
}

export function writeStreamOf(response: HTTPResult) {
  return response.getWriteStream(
    response.getContentType(),
    response.getStatus(),
  );
}

function completeBodySize(response: HTTPResult): number {
  if (!response.isStream()) {
    return Buffer.byteLength(response.getBody());
  }
  const stream = writeStreamOf(response);
  return stream.writableEnded && !stream.destroyed ? stream.readableLength : 0;
}

export function hasOwnFraming(
  response: HTTPResult,
  res: ServerResponse,
): boolean {
  return (
    headerOf(response, res, "Transfer-Encoding") !== undefined ||
    headerOf(response, res, "Trailer") !== undefined
  );
}

function isCompressible(response: HTTPResult, res: ServerResponse): boolean {
  const status = response.getStatus();
  return (
    status >= 200 &&
    !UNCOMPRESSED_STATUSES.has(status) &&
    COMPRESSIBLE_TYPE.test(response.getContentType()) &&
    !hasOwnFraming(response, res) &&
    completeBodySize(response) > MIN_NEGOTIATED_BYTES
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
 * A 500 stays as it is, because only the send methods of `HTTPResult` log it.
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
  addVary(response, "Accept-Encoding", res);
  return acceptsGzip(res.req.headers["accept-encoding"]?.toString());
}

/** The headers of `response` for an answer whose body is not the plain one: its length is left out, on `res` too. */
export function lengthlessHeaders(
  response: HTTPResult,
  res: ServerResponse,
): OutgoingHttpHeaders {
  const headers: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(response.peekHeaders() ?? {})) {
    headers[name.toLowerCase()] = value;
  }
  delete headers["content-length"];
  res.removeHeader("Content-Length");
  return headers;
}

function snapshotGzipHeaders(
  response: HTTPResult,
  res: ServerResponse,
): OutgoingHttpHeaders {
  const headers = lengthlessHeaders(response, res);
  const tag = headerOf(response, res, "ETag");
  if (tag) {
    headers.etag = weakTag(tag);
  }
  headers["content-type"] = response.getContentType();
  headers["content-encoding"] = "gzip";
  return headers;
}

/**
 * Runs `callback` once the completions that have already reached this process
 * are handled: after a busy event loop, a timer fires before them.
 */
function afterArrivedCompletions(callback: () => void): void {
  setImmediate(callback);
}

/**
 * Compresses `body` on the thread pool, and takes over on the main thread
 * once the pool has stalled. Its few threads also serve the file reads, DNS
 * lookups and password hashes of every module, and a compression queued behind
 * slow ones would hold its answer for as long. The compression left in the
 * queue tells when the pool moves again.
 */
function compressOnPool(
  body: string | Buffer,
  byteLength: number,
): Promise<Buffer> {
  const patienceMs = STALL_MS + byteLength / MIN_POOL_BYTES_PER_MS;
  return new Promise((resolve, reject) => {
    let isCompleted = false;
    let watch: NodeJS.Timeout;
    const watchForStall = () => {
      const seenCount = completedCount;
      const takeOverIfStalled = () => {
        if (isCompleted) {
          return;
        }
        if (completedCount !== seenCount) {
          watchForStall();
          return;
        }
        stalledAtCount = completedCount;
        resolve(gzipSync(body, GZIP_OPTIONS));
      };
      watch = setTimeout(
        () => afterArrivedCompletions(takeOverIfStalled),
        patienceMs,
      );
    };
    watchForStall();
    gzip(body, GZIP_OPTIONS, (error, compressed) => {
      isCompleted = true;
      completedCount += 1;
      clearTimeout(watch);
      if (error) {
        reject(error);
        return;
      }
      resolve(compressed);
    });
  });
}

function compress(body: string | Buffer): Awaitable<Buffer> {
  const byteLength = Buffer.byteLength(body);
  return byteLength <= MAX_MAIN_THREAD_GZIP_BYTES ||
    stalledAtCount === completedCount
    ? gzipSync(body, GZIP_OPTIONS)
    : compressOnPool(body, byteLength);
}

export async function sendGzip(
  isHeadRequest: boolean,
  response: HTTPResult,
  res: ServerResponse,
): Promise<void> {
  const status = response.getStatus();
  const headers = snapshotGzipHeaders(response, res);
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
