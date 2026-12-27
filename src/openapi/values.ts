import ts from "typescript";

import type { FunctionNode } from "./source-code";
import { isCallable, type LiveObject, type LiveValue } from "./loaded-code";

/** The request context, or what `path` names inside it, such as `.url.searchParams`. */
interface RequestValue {
  kind: "request";
  path: string;
}

/** The body the client sent, or the field `path` names inside it. */
interface BodyValue {
  kind: "body";
  path: string;
}

/** Every text, number or boolean an expression can hold. */
interface LiteralsValue {
  kind: "literals";
  values: ReadonlyArray<string | number | boolean>;
}

/** An argument the caller leaves out, or a property the object does not have. */
interface AbsentValue {
  kind: "absent";
}

/** A function, with the variables its code names. */
export interface FunctionValue {
  kind: "function";
  node: FunctionNode;
  scope: Scope;
}

interface ObjectValue {
  kind: "object";
  node: ts.ObjectLiteralExpression;
  scope: Scope;
}

/** A function or an object the loaded module holds. */
interface HeldValue {
  kind: "live";
  value: object;
}

interface TypedValue {
  kind: "typed";
  type: ts.Type;
}

/** What the reader knows of a value without running the code. */
export type Value =
  | RequestValue
  | BodyValue
  | LiteralsValue
  | AbsentValue
  | FunctionValue
  | ObjectValue
  | HeldValue
  | TypedValue;

export type Scope = ReadonlyMap<ts.Symbol, Value>;

export type Arguments = ReadonlyArray<Value | undefined>;

/** The functions a call can run, none when they are unknown, and what they receive. */
export interface Call {
  targets: FunctionValue[];
  args: Arguments;
}

export const REQUEST: Value = { kind: "request", path: "" };

export const BODY: Value = { kind: "body", path: "" };

export const ABSENT: Value = { kind: "absent" };

export const EMPTY_SCOPE: Scope = new Map();

export const UNKNOWN_TYPE = ts.TypeFlags.Any | ts.TypeFlags.Unknown;

const keys = new WeakMap<LiveObject, number>();
let lastKey = 0;

/** A number that stands for the object. */
export function objectKey(owner: LiveObject): number {
  const known = keys.get(owner);
  if (known !== undefined) {
    return known;
  }
  lastKey += 1;
  keys.set(owner, lastKey);
  return lastKey;
}

function valueKey(value: Value): string {
  switch (value.kind) {
    case "request":
    case "body":
      return `${value.kind}${value.path}`;
    case "literals":
      return JSON.stringify(value.values);
    case "absent":
      return "absent";
    case "typed":
      return `type${objectKey(value.type)}`;
    case "live":
      return `live${objectKey(value.value)}`;
    default:
      return `${value.kind}${objectKey(value.node)}(${scopeKey(value.scope)})`;
  }
}

const scopeKeys = new WeakMap<Scope, string>();

/** A text that two scopes share when they hold the same values. */
export function scopeKey(scope: Scope): string {
  const known = scopeKeys.get(scope);
  if (known !== undefined) {
    return known;
  }
  const key = [...scope]
    .map(([symbol, value]) => `${objectKey(symbol)}=${valueKey(value)}`)
    .sort()
    .join(",");
  scopeKeys.set(scope, key);
  return key;
}

/** How deep functions and objects hold one another in the value. */
export function nestingOf(value: Value): number {
  return value.kind === "function" || value.kind === "object"
    ? 1 + Math.max(0, ...[...value.scope.values()].map(nestingOf))
    : 0;
}

function isLiteral(value: LiveValue): value is string | number | boolean {
  return (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

/** Whether a condition holds for the value. Unknown for an object, which `anyOf` gives even when the code may leave it out. */
export function truthOf(value: Value | undefined): boolean | undefined {
  if (value?.kind === "absent") {
    return false;
  }
  const truths = new Set(
    value?.kind === "literals" ? value.values.map(Boolean) : [],
  );
  return truths.size === 1 ? truths.has(true) : undefined;
}

/** What one of the values gives: all their literals, else the one that comes from the request, else a function, else an object. */
export function anyOf(values: Arguments): Value | undefined {
  if (values.length === 1 || values.every((value) => value === ABSENT)) {
    return values[0];
  }
  const literals = values.flatMap((value) =>
    value?.kind === "literals" ? [value.values] : [],
  );
  if (literals.length === values.length) {
    return { kind: "literals", values: [...new Set(literals.flat())] };
  }
  const isSent = (value: Value | undefined) =>
    value?.kind === "request" || value?.kind === "body";
  const isFunction = (value: Value | undefined) =>
    value?.kind === "function" ||
    (value?.kind === "live" && isCallable(value.value));
  const isObject = (value: Value | undefined) =>
    value?.kind === "object" || value?.kind === "live";
  return (
    values.find(isSent) ?? values.find(isFunction) ?? values.find(isObject)
  );
}

/** Whether the scope holds the body the client sent. */
export function holdsBody(scope: Scope): boolean {
  return [...scope.values()].some(
    (value) =>
      value.kind === "body" || ("scope" in value && holdsBody(value.scope)),
  );
}

export function toValue(value: LiveValue): Value | undefined {
  if (value === undefined) {
    return undefined;
  }
  return isLiteral(value)
    ? { kind: "literals", values: [value] }
    : { kind: "live", value };
}
