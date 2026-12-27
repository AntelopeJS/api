import type ts from "typescript";

import { objectKey } from "./values";

/** An `HTTPResult` the code builds. */
export interface BuiltAnswer {
  status: number;
  /** Whether it is thrown, so that a `catch` around the call can stop it. */
  isThrown: boolean;
  body?: ts.Type | "text";
  /** The text of the body, when the code writes it out. */
  texts: readonly string[];
  contentType?: string;
}

export interface RequestRead {
  in: "query" | "header";
  name: string;
  multiple: boolean;
}

/** What the code shows of one field of the body. */
export interface FieldEvidence {
  /** The Standard Schema validators the field goes through. */
  validators: Set<object>;
  /** The types the code gives to the field, or narrows it to. */
  types: Set<ts.Type>;
}

/** What a function, and all that it calls, does with a request. */
export interface Facts {
  reads: Map<string, RequestRead>;
  answers: Map<string, BuiltAnswer>;
  /** By the path of the field, such as `.source.type`; the empty path is the whole body. */
  body: Map<string, FieldEvidence>;
  /** Where the request goes out of the code the reader can follow. */
  unread: Set<string>;
  readsBearer: boolean;
}

export function emptyFacts(): Facts {
  return {
    reads: new Map(),
    answers: new Map(),
    body: new Map(),
    unread: new Set(),
    readsBearer: false,
  };
}

export function addRead(facts: Facts, read: RequestRead): void {
  const key = `${read.in} ${read.name}`;
  facts.reads.set(key, {
    ...read,
    multiple: read.multiple || facts.reads.get(key)?.multiple === true,
  });
}

export function addAnswer(facts: Facts, answer: BuiltAnswer): void {
  const { status, isThrown, body, contentType, texts } = answer;
  const bodyKey = body && body !== "text" ? objectKey(body) : body;
  facts.answers.set(
    [status, isThrown, bodyKey, contentType, ...texts].join("|"),
    answer,
  );
}

export function evidenceAt(facts: Facts, path: string): FieldEvidence {
  const evidence = facts.body.get(path) ?? {
    validators: new Set(),
    types: new Set(),
  };
  facts.body.set(path, evidence);
  return evidence;
}

/** Adds what a called function does to what its caller does. */
export function addFacts(target: Facts, source: Facts, isThrown = false): void {
  source.reads.forEach((read) => addRead(target, read));
  source.answers.forEach((answer) =>
    addAnswer(target, isThrown ? { ...answer, isThrown } : answer),
  );
  source.body.forEach(({ validators, types }, path) => {
    const evidence = evidenceAt(target, path);
    validators.forEach((validator) => evidence.validators.add(validator));
    types.forEach((type) => evidence.types.add(type));
  });
  source.unread.forEach((reason) => target.unread.add(reason));
  target.readsBearer ||= source.readsBearer;
}
