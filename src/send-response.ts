import type { ServerResponse } from "node:http";
import type { HTTPResult } from "@antelopejs/interface-api";

import { getConfig } from "./module-config";
import { negotiateGzip, sendGzip } from "./compression";
import { destroyStreamOnClose, failOnStreamError } from "./request-failure";
import { answerNotModified } from "./revalidation";
import type { Awaitable } from "./thenable";

/** Sends `response` as it is, without its body to a HEAD request. */
export function handleResult(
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

/** Sends `response` in the form its client asked for: `304`, gzip or as it is. */
export function sendNegotiated(
  isHeadRequest: boolean,
  response: HTTPResult,
  res: ServerResponse,
): Awaitable<void> {
  const { compression, etag } = getConfig();
  const isGzipped = compression !== false && negotiateGzip(response, res);
  if (etag !== false && answerNotModified(response, res)) {
    return;
  }
  if (isGzipped) {
    return sendGzip(isHeadRequest, response, res);
  }
  failOnStreamError(response, res);
  destroyStreamOnClose(response, res);
  handleResult(isHeadRequest, response, res);
}
