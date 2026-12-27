import { STATUS_CODES } from "node:http";
import ts from "typescript";

import type { BuiltAnswer } from "./facts";
import type { ReadRoute } from "./route-reader";
import { membersOf, NOTHING, type SchemaWriter } from "./schema-writer";
import { type FunctionValue, UNKNOWN_TYPE } from "./values";
import {
  type Content,
  JSON_TYPE,
  type OpenApiAnswer,
  STRING,
  TEXT_TYPE,
} from "./open-api";

const OK = 200;

const FIRST_ERROR = 400;

const REASONS = new Map(Object.entries(STATUS_CODES));

/** One answer of an operation, while the ways the code gives it add up. */
class Answer {
  private readonly texts = new Set<string>();
  private readonly types = new Map<string, Set<ts.Type | "text">>();

  add(contentType: string, body: ts.Type | "text"): void {
    const known = this.types.get(contentType) ?? new Set<ts.Type | "text">();
    this.types.set(contentType, known.add(body));
  }

  addBuilt({ body, texts, contentType }: BuiltAnswer): void {
    texts.forEach((text) => this.texts.add(text));
    if (body) {
      this.add(contentType ?? (body === "text" ? TEXT_TYPE : JSON_TYPE), body);
    }
  }

  write(status: string, writer: SchemaWriter): OpenApiAnswer {
    const content: Content = {};
    for (const [contentType, bodies] of this.types) {
      const types = [...bodies].filter(
        (body): body is ts.Type => body !== "text",
      );
      const schemas = [
        ...(bodies.has("text") ? [STRING] : []),
        ...(types.length > 0 ? [writer.writeAny(types)] : []),
      ];
      content[contentType] = {
        schema: schemas.length > 1 ? { anyOf: schemas } : (schemas[0] ?? {}),
      };
    }
    return {
      description:
        [...this.texts].sort().join("\n") || REASONS.get(status) || status,
      ...(this.types.size > 0 && { content }),
    };
  }
}

/** The answers of one route by status, or a report that one is unknown. */
interface WrittenAnswers {
  answers: Record<string, OpenApiAnswer>;
  isKnown: boolean;
}

/** Writes what a route can answer: the values its handler returns, and each `HTTPResult` its code builds. */
export class AnswerWriter {
  private readonly writer: SchemaWriter;
  private readonly checker: ts.TypeChecker;

  constructor(writer: SchemaWriter, checker: ts.TypeChecker) {
    this.writer = writer;
    this.checker = checker;
  }

  write({ callback, facts, sources }: ReadRoute): WrittenAnswers {
    const answers = new Map<number, Answer>();
    const answerOf = (status: number): Answer => {
      const answer = answers.get(status) ?? new Answer();
      answers.set(status, answer);
      return answer;
    };
    for (const source of sources) {
      if (source.in === "response") {
        answerOf(OK).add(source.contentType, "text");
      }
    }
    const isStream = answers.has(OK);
    facts.answers.forEach((answer) => answerOf(answer.status).addBuilt(answer));

    const values = isStream ? [] : this.returnedBy(callback);
    const isUntyped =
      values === undefined || values.some(({ flags }) => flags & UNKNOWN_TYPE);
    for (const type of isUntyped ? [] : values) {
      const answer = answerOf(OK);
      if (type.flags & ts.TypeFlags.StringLike) {
        answer.add(TEXT_TYPE, "text");
      } else if (!(type.flags & NOTHING)) {
        answer.add(JSON_TYPE, type);
      }
    }
    const isKnown =
      !isUntyped && [...answers.keys()].some((status) => status < FIRST_ERROR);
    if (!isKnown) {
      answerOf(OK);
    }
    return {
      answers: Object.fromEntries(
        [...answers]
          .sort(([first], [second]) => first - second)
          .map(([status, answer]) => [
            status,
            answer.write(String(status), this.writer),
          ]),
      ),
      isKnown,
    };
  }

  /** What the handler returns besides an `HTTPResult`, or undefined when its code was not found. */
  private returnedBy(
    callback: FunctionValue | undefined,
  ): ts.Type[] | undefined {
    const signature =
      callback && this.checker.getSignatureFromDeclaration(callback.node);
    const returned =
      signature && this.checker.getAwaitedType(signature.getReturnType());
    return (
      returned &&
      membersOf(returned).filter(
        (type) => type.getSymbol()?.name !== "HTTPResult",
      )
    );
  }
}
