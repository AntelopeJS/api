import ts from "typescript";

import type { Evaluator } from "./evaluator";
import {
  bareExpression,
  type FunctionNode,
  isAccess,
  parametersOf,
  propertyOf,
  rethrows,
  type SourceCode,
} from "./source-code";
import {
  addAnswer,
  addFacts,
  addRead,
  type BuiltAnswer,
  emptyFacts,
  evidenceAt,
  type Facts,
} from "./facts";
import {
  type Arguments,
  type FunctionValue,
  holdsBody,
  objectKey,
  type Scope,
  scopeKey,
  UNKNOWN_TYPE,
  type Value,
} from "./values";
import { isVacuous, unbranded } from "./schema-writer";

const HEADERS = ".rawRequest.headers";

const QUERY = ".url.searchParams";

const RESPONSE = ".response";

const OK = 200;

const QUERY_READERS = new Set(["get", "getAll", "has"]);

const QUERY_WALKERS = new Set(["entries", "forEach", "keys", "values"]);

const READS_ALL_QUERY = "reads every query parameter the client sends";

const VALIDATORS = new Set([
  "parse",
  "safeParse",
  "parseAsync",
  "safeParseAsync",
]);

const AUTHORIZATION = "authorization";

const BEARER = /bearer/i;

const MAX_DEPTH = 60;

const RESULT_CLASS = "HTTPResult";

const OWN_KEY_TEST = /\bhasOwn(Property\.call)?$/;

const EQUALITY = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

type BuiltBody = Pick<BuiltAnswer, "body" | "texts">;

interface Reading {
  node: FunctionNode;
  scope: Scope;
  facts: Facts;
  depth: number;
  /** Whether what is read is thrown. */
  isThrown: boolean;
  /** Whether the scope holds the body, so that its fields are worth looking for. */
  hasBody: boolean;
}

/** Reads what the code of a route does with a request, by following its calls. */
export class Tracer {
  private readonly known = new Map<string, Facts>();
  private readonly code: SourceCode;
  private readonly checker: ts.TypeChecker;
  private readonly evaluator: Evaluator;

  constructor(code: SourceCode, evaluator: Evaluator) {
    this.code = code;
    this.checker = code.checker;
    this.evaluator = evaluator;
  }

  /** What a function does when it is called with the arguments. */
  trace(
    { node, scope }: FunctionValue,
    args: Arguments = [],
    depth = 0,
  ): Facts {
    const bound = this.evaluator.bind(node, args, scope);
    const key = `${objectKey(node)}(${scopeKey(bound)})`;
    const known = this.known.get(key);
    if (known) {
      return known;
    }
    const facts = emptyFacts();
    this.known.set(key, facts);
    if (depth < MAX_DEPTH) {
      const at: Reading = {
        node,
        scope: bound,
        facts,
        depth,
        isThrown: false,
        hasBody: holdsBody(bound),
      };
      parametersOf(node).forEach((parameter, index) =>
        this.readPattern(parameter.name, args[index], at),
      );
      this.read(node.body, at);
    }
    return facts;
  }

  private read(node: ts.Node, at: Reading): void {
    if (ts.isFunctionLike(node)) {
      return;
    }
    if (ts.isTryStatement(node) && node.catchClause) {
      this.readCaught(node.tryBlock, rethrows(node.catchClause), at);
      this.read(node.catchClause.block, at);
      if (node.finallyBlock) {
        this.read(node.finallyBlock, at);
      }
      return;
    }
    if (ts.isThrowStatement(node)) {
      this.read(node.expression, { ...at, isThrown: true });
      return;
    }
    if (ts.isIfStatement(node) || ts.isConditionalExpression(node)) {
      this.readBranches(node, at);
      return;
    }
    if (ts.isCallExpression(node)) {
      this.readCall(node, at);
      return;
    }
    if (ts.isNewExpression(node)) {
      this.readNew(node, at);
    }
    if (isAccess(node)) {
      this.readHeader(node, at);
    }
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const { name, initializer } = node;
      if (ts.isObjectBindingPattern(name)) {
        this.readPattern(name, this.evaluate(initializer, at), at);
      }
    }
    if (ts.isForInStatement(node) && this.readKeyLoop(node, at)) {
      return;
    }
    const isWalk = ts.isForOfStatement(node) || ts.isSpreadElement(node);
    if (isWalk && this.isQuery(node.expression, at)) {
      at.facts.unread.add(READS_ALL_QUERY);
    }
    if (at.hasBody) {
      this.readField(node, at);
    }
    ts.forEachChild(node, (child) => this.read(child, at));
  }

  /** Reads the branches a condition can lead to, one alone when the condition does not depend on the request. */
  private readBranches(
    node: ts.IfStatement | ts.ConditionalExpression,
    at: Reading,
  ): void {
    const [condition, whenTrue, whenFalse] = ts.isIfStatement(node)
      ? [node.expression, node.thenStatement, node.elseStatement]
      : [node.condition, node.whenTrue, node.whenFalse];
    const isTrue = this.evaluator.holds(condition, at.scope, at.depth);
    this.read(condition, at);
    if (isTrue !== false) {
      this.read(whenTrue, at);
    }
    if (isTrue !== true && whenFalse) {
      this.read(whenFalse, at);
    }
  }

  /** Reads the body of `for (const key in table)` once for each key of a table the code writes out. */
  private readKeyLoop(node: ts.ForInStatement, at: Reading): boolean {
    const keys = this.evaluator.keysOf(this.evaluate(node.expression, at));
    const name = ts.isVariableDeclarationList(node.initializer)
      ? node.initializer.declarations[0].name
      : undefined;
    const symbol = name && this.checker.getSymbolAtLocation(name);
    if (!keys || !symbol) {
      return false;
    }
    for (const key of keys) {
      const scope = new Map(at.scope);
      scope.set(symbol, { kind: "literals", values: [key] });
      this.read(node.statement, { ...at, scope });
    }
    return true;
  }

  private evaluate(
    expression: ts.Expression,
    { scope, depth }: Reading,
  ): Value | undefined {
    return this.evaluator.evaluate(expression, scope, depth);
  }

  /** Reads code whose thrown answers a handler stops, unless it throws them again. */
  private readCaught(node: ts.Node, isRethrown: boolean, at: Reading): void {
    const facts = emptyFacts();
    this.read(node, { ...at, facts });
    if (!isRethrown) {
      for (const [key, answer] of facts.answers) {
        if (answer.isThrown) {
          facts.answers.delete(key);
        }
      }
    }
    addFacts(at.facts, facts);
  }

  /** Reads `const { name } = value`, for the headers and the body. */
  private readPattern(
    pattern: ts.BindingName,
    value: Value | undefined,
    at: Reading,
  ): void {
    if (!ts.isObjectBindingPattern(pattern)) {
      return;
    }
    for (const element of pattern.elements) {
      if (element.dotDotDotToken) {
        continue;
      }
      const name = propertyOf(element);
      if (value?.kind === "request" && value.path === HEADERS) {
        this.addHeader(name, at);
      } else if (value?.kind === "body") {
        this.addType(`${value.path}.${name}`, element.name, at);
      }
      const held = this.evaluator.member(value, name, at.depth);
      this.readPattern(element.name, held, at);
    }
  }

  private readHeader(
    node: ts.PropertyAccessExpression | ts.ElementAccessExpression,
    at: Reading,
  ): void {
    const owner = this.evaluate(node.expression, at);
    if (owner?.kind !== "request" || owner.path !== HEADERS) {
      return;
    }
    if (ts.isPropertyAccessExpression(node)) {
      this.addHeader(node.name.text, at);
      return;
    }
    const name = this.evaluate(node.argumentExpression, at);
    if (name?.kind === "literals") {
      name.values.forEach((value) => this.addHeader(String(value), at));
    } else {
      const text = node.argumentExpression.getText();
      at.facts.unread.add(`reads a header by a computed name, ${text}`);
    }
  }

  /** A route reads a bearer credential when the function that reads the header says so by a name or a text. */
  private addHeader(header: string, { facts, node }: Reading): void {
    const name = header.toLowerCase();
    addRead(facts, { in: "header", name, multiple: false });
    facts.readsBearer ||= name === AUTHORIZATION && BEARER.test(node.getText());
  }

  private readField(node: ts.Node, at: Reading): void {
    if (ts.isBinaryExpression(node) && EQUALITY.has(node.operatorToken.kind)) {
      this.readComparison(node.left, node.right, at);
      this.readComparison(node.right, node.left, at);
      return;
    }
    if (!ts.isIdentifier(node) && !isAccess(node)) {
      return;
    }
    const isName =
      ts.isIdentifier(node) &&
      (ts.isPropertyAccessExpression(node.parent) ||
        ts.isPropertyAssignment(node.parent)) &&
      node.parent.name === node;
    const value = isName ? undefined : this.evaluate(node, at);
    if (value?.kind === "body") {
      this.addType(value.path, node, at);
    }
  }

  private addType(path: string, node: ts.Node, { facts }: Reading): void {
    const { types } = evidenceAt(facts, path);
    const type = this.checker.getTypeAtLocation(node);
    if (!isVacuous(type, this.checker)) {
      types.add(this.checker.getBaseTypeOfLiteralType(type));
    }
  }

  /** A field compared with a value has the type of that value. */
  private readComparison(
    field: ts.Expression,
    other: ts.Expression,
    at: Reading,
  ): void {
    const value = this.evaluate(field, at);
    const type = this.checker.getTypeAtLocation(other);
    if (value?.kind === "body" && !isVacuous(type, this.checker)) {
      evidenceAt(at.facts, value.path).types.add(
        type.isUnion() ? type : this.checker.getBaseTypeOfLiteralType(type),
      );
    }
  }

  private readCall(call: ts.CallExpression, at: Reading): void {
    const callee = bareExpression(call.expression);
    const { targets, args } = this.evaluator.callOf(call, at.scope, at.depth);
    if (
      ts.isPropertyAccessExpression(callee) &&
      this.readMethod(callee, call, args, at)
    ) {
      return;
    }
    if (ts.isPropertyAccessExpression(callee)) {
      this.read(callee.expression, at);
    }
    call.arguments.forEach((argument) => this.read(argument, at));
    for (const target of targets) {
      addFacts(at.facts, this.trace(target, args, at.depth + 1), at.isThrown);
    }
    if (targets.length === 0 && !this.isAbsent(call, at)) {
      this.readUnknownCall(callee, args, at);
    }
  }

  /** Whether `owner.method?.()` calls nothing, because the loaded owner has no such method. */
  private isAbsent(call: ts.CallExpression, at: Reading): boolean {
    const callee = bareExpression(call.expression);
    return (
      call.questionDotToken !== undefined &&
      ts.isPropertyAccessExpression(callee) &&
      this.evaluate(callee.expression, at)?.kind === "live"
    );
  }

  /** Reads `searchParams.get(name)`, `schema.parse(body)` and `promise.catch(handler)`; false for another method. */
  private readMethod(
    callee: ts.PropertyAccessExpression,
    call: ts.CallExpression,
    args: Arguments,
    at: Reading,
  ): boolean {
    const method = callee.name.text;
    const [first] = args;
    if (QUERY_READERS.has(method) && this.isQuery(callee.expression, at)) {
      const text = call.arguments[0]?.getText() ?? "";
      this.addQuery({ name: first, text }, method === "getAll", at);
      return true;
    }
    if (QUERY_WALKERS.has(method) && this.isQuery(callee.expression, at)) {
      at.facts.unread.add(READS_ALL_QUERY);
      return false;
    }
    if (VALIDATORS.has(method) && first?.kind === "body") {
      return this.addValidator(callee.expression, first.path, at);
    }
    if (method === "getWriteStream") {
      return this.addStream(this.evaluate(callee.expression, at), args, at);
    }
    if (method === "catch" && args.length === 1) {
      this.readCaught(callee.expression, false, at);
      this.readCallback(first, at);
      return true;
    }
    return false;
  }

  private isQuery(expression: ts.Expression, at: Reading): boolean {
    const value = this.evaluate(expression, at);
    return value?.kind === "request" && value.path === QUERY;
  }

  /** Records the stream `context.response.getWriteStream(type, status)` opens. */
  private addStream(
    owner: Value | undefined,
    [contentType, status]: Arguments,
    { facts }: Reading,
  ): boolean {
    if (owner?.kind !== "request" || owner.path !== RESPONSE) {
      return false;
    }
    addAnswer(facts, {
      status: status?.kind === "literals" ? Number(status.values[0]) : OK,
      isThrown: false,
      body: "text",
      texts: [],
      contentType:
        contentType?.kind === "literals"
          ? String(contentType.values[0])
          : undefined,
    });
    return true;
  }

  private addQuery(
    { name, text }: { name: Value | undefined; text: string },
    multiple: boolean,
    { facts }: Reading,
  ): void {
    if (name?.kind !== "literals") {
      facts.unread.add(`reads a query parameter by a computed name, ${text}`);
      return;
    }
    name.values.forEach((value) =>
      addRead(facts, { in: "query", name: String(value), multiple }),
    );
  }

  /** Records the validator itself when the loaded module holds it, else the type it accepts. */
  private addValidator(
    schema: ts.Expression,
    path: string,
    { facts, scope }: Reading,
  ): boolean {
    const validator = this.evaluator.liveOf(schema, scope);
    const input = this.inputOf(schema);
    if (validator && "~standard" in validator) {
      evidenceAt(facts, path).validators.add(validator);
    } else if (input && !isVacuous(input, this.checker)) {
      evidenceAt(facts, path).types.add(input);
    }
    return validator !== undefined || input !== undefined;
  }

  /** The type a Standard Schema validator, such as a Zod schema, accepts. */
  private inputOf(schema: ts.Expression): ts.Type | undefined {
    let type: ts.Type | undefined = this.checker.getTypeAtLocation(schema);
    for (const name of ["~standard", "types", "input"]) {
      const property: ts.Symbol | undefined = type?.getProperty(name);
      type =
        property &&
        this.checker.getNonNullableType(this.checker.getTypeOfSymbol(property));
    }
    return type;
  }

  private readCallback(value: Value | undefined, at: Reading): void {
    const callback = this.evaluator.asFunction(value);
    if (callback) {
      const unknown = parametersOf(callback.node).map(() => undefined);
      addFacts(at.facts, this.trace(callback, unknown, at.depth + 1));
    }
  }

  /** A call this cannot follow: its callbacks run, and what it does with the request is unknown. */
  private readUnknownCall(
    callee: ts.Expression,
    args: Arguments,
    at: Reading,
  ): void {
    const text = callee.getText();
    const isLibrary = this.code.isRuntimeLibrary(callee);
    for (const value of args) {
      this.readCallback(value, at);
      const isRead =
        value?.kind === "request" &&
        !OWN_KEY_TEST.test(text) &&
        (value.path === HEADERS ||
          value.path === QUERY ||
          (value.path === "" && !isLibrary));
      if (isRead) {
        at.facts.unread.add(
          `gives ${value.path.slice(1) || "the request"} to ${text}`,
        );
      }
    }
  }

  private readNew(node: ts.NewExpression, at: Reading): void {
    const callee = bareExpression(node.expression);
    const name = ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : callee.getText();
    if (name !== RESULT_CLASS) {
      return;
    }
    const [statusNode, bodyNode, typeNode] = node.arguments ?? [];
    const status = statusNode && this.evaluate(statusNode, at);
    const contentType = typeNode && this.evaluate(typeNode, at);
    if (statusNode && status?.kind !== "literals") {
      at.facts.unread.add("answers a computed status");
      return;
    }
    const statuses = status?.kind === "literals" ? status.values : [OK];
    const bodies = bodyNode ? this.bodiesOf(bodyNode, at) : [{ texts: [] }];
    for (const value of statuses) {
      for (const body of bodies) {
        addAnswer(at.facts, {
          status: Number(value),
          isThrown: at.isThrown,
          ...body,
          contentType:
            contentType?.kind === "literals"
              ? String(contentType.values[0])
              : undefined,
        });
      }
    }
  }

  /** Each body an expression can give: one for each side of a condition. */
  private bodiesOf(node: ts.Expression, at: Reading): BuiltBody[] {
    const bare = bareExpression(node);
    const definition = ts.isIdentifier(bare)
      ? this.code.definitionOf(bare)
      : bare;
    if (!definition || !ts.isConditionalExpression(definition)) {
      return [this.describeBody(node, at)];
    }
    const { condition, whenTrue, whenFalse } = definition;
    const isTrue = this.evaluator.holds(condition, at.scope, at.depth);
    return [
      ...(isTrue === false ? [] : this.bodiesOf(whenTrue, at)),
      ...(isTrue === true ? [] : this.bodiesOf(whenFalse, at)),
    ];
  }

  private describeBody(node: ts.Expression, at: Reading): BuiltBody {
    const value = this.evaluate(node, at);
    if (value?.kind === "literals") {
      const texts = value.values.filter(
        (text): text is string => typeof text === "string",
      );
      return { body: "text", texts };
    }
    const type = unbranded(
      value?.kind === "typed"
        ? value.type
        : this.checker.getTypeAtLocation(node),
    );
    if (type.flags & (UNKNOWN_TYPE | ts.TypeFlags.Undefined)) {
      return { texts: [] };
    }
    return type.flags & ts.TypeFlags.StringLike
      ? { body: "text", texts: [] }
      : { body: type, texts: [] };
  }
}
