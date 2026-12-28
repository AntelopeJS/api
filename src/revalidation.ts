import { hash } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { HTTPResult } from "@antelopejs/interface-api";

import {
  hasOwnFraming,
  headerOf,
  lengthlessHeaders,
  MIN_NEGOTIATED_BYTES,
} from "./compression";

const OK_STATUS = 200;
const NOT_MODIFIED_STATUS = 304;
const SAFE_METHODS = ["GET", "HEAD"];
const NO_STORE = /\bno-store\b/i;

/** A text has at least as many bytes as characters, so a long one is not counted. */
function isOverMinimum(body: string): boolean {
  return (
    body.length > MIN_NEGOTIATED_BYTES ||
    Buffer.byteLength(body) > MIN_NEGOTIATED_BYTES
  );
}

function isTaggable(response: HTTPResult, res: ServerResponse): boolean {
  return (
    SAFE_METHODS.includes(res.req.method ?? "") &&
    response.getStatus() === OK_STATUS &&
    !response.isStream() &&
    isOverMinimum(response.getBody()) &&
    headerOf(response, res, "ETag") === undefined &&
    !NO_STORE.test(headerOf(response, res, "Cache-Control") ?? "") &&
    !hasOwnFraming(response, res)
  );
}

function holdsTag(res: ServerResponse, tag: string): boolean {
  const held = res.req.headers["if-none-match"]?.split(",") ?? [];
  return held.some((entry) => entry.trim() === tag);
}

/**
 * Tags a complete `200` over 1 KB with a weak `ETag` of its body, and answers
 * `304` without the body when the client already holds that tag. Returns
 * whether it answered.
 *
 * An answer keeps its own `ETag`, and one with `Cache-Control: no-store` gets
 * none. The tag goes on `res`, because several requests may share `response`.
 */
export function answerNotModified(
  response: HTTPResult,
  res: ServerResponse,
): boolean {
  if (!isTaggable(response, res)) {
    return false;
  }
  const tag = `W/"${hash("sha1", response.getBody(), "base64url")}"`;
  res.setHeader("ETag", tag);
  if (!holdsTag(res, tag)) {
    return false;
  }
  const headers = lengthlessHeaders(response, res);
  delete headers["content-type"];
  res.removeHeader("Content-Type");
  res.writeHead(NOT_MODIFIED_STATUS, headers).end();
  return true;
}
