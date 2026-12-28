import type { HandlerResult } from "./route-table";

const PERCENT_ESCAPE = /%[0-9A-Fa-f]{2}/g;
const CANONICAL_SEGMENT = /^[A-Za-z0-9._~!$&'()*+,;=:@-]+$/;
const UNSAFE_CHARACTERS = /[^A-Za-z0-9._~!$&'()*+,;=:@%-]+/g;
const MALFORMED_ESCAPE = /%(?![0-9A-Fa-f]{2})/;
const ENCODED_SLASH = /%2f/gi;
const ESCAPED_ENCODED_SLASH = "%252F";

function percentEncoded(text: string): string {
  return Array.from(
    Buffer.from(text),
    (byte) => `%${byte.toString(16).toUpperCase().padStart(2, "0")}`,
  ).join("");
}

/**
 * The one spelling of a path segment that routes are matched on, for a request
 * and for a registered location. A character a segment may hold as it is
 * (`pchar` in RFC 3986) is written so, and any other as an upper-case percent
 * escape: `%61dmin` is `admin`, and `thé` is `th%C3%A9`. No spelling can then
 * slip a request past a route or a guard, while an encoded `/` stays inside
 * its segment. A segment that holds a malformed escape stays as sent, since
 * decoding `%%370` would form a new one.
 */
export function canonicalSegment(segment: string): string {
  if (CANONICAL_SEGMENT.test(segment) || MALFORMED_ESCAPE.test(segment)) {
    return segment;
  }
  return segment
    .replace(UNSAFE_CHARACTERS, percentEncoded)
    .replace(PERCENT_ESCAPE, (escape) => {
      const code = Number.parseInt(escape.slice(1), 16);
      const character = String.fromCharCode(code);
      return CANONICAL_SEGMENT.test(character)
        ? character
        : escape.toUpperCase();
    });
}

/**
 * The path segments a request is matched on: the non-empty segments of the
 * URL path, each in its canonical spelling.
 */
export function pathSegments(url: URL): string[] {
  return url.pathname
    .split("/")
    .filter((segment) => segment)
    .map(canonicalSegment);
}

function decodeParameter(value: string, isCatchAll: boolean): string {
  try {
    return decodeURIComponent(
      isCatchAll ? value.replace(ENCODED_SLASH, ESCAPED_ENCODED_SLASH) : value,
    );
  } catch {
    return value;
  }
}

/**
 * Decodes the parameters of a match in place. Matching reads the segments as
 * sent, so an encoded `/` stays inside its parameter. A catch-all parameter
 * keeps it as `%2F`, since a `/` there separates two segments. A malformed
 * escape leaves its value as sent.
 */
export function decodeParameters({
  parameters,
  catchAll,
}: HandlerResult): HandlerResult["parameters"] {
  for (const [name, value] of Object.entries(parameters)) {
    if (value.includes("%")) {
      parameters[name] = decodeParameter(value, name === catchAll);
    }
  }
  return parameters;
}
