import ts from "typescript";

import {
  literalOf,
  returnedBy,
  textOfTemplate,
  truthOfCondition,
  valueOfFallback,
} from "./conditions";
import {
  type Callable,
  heldBy,
  isCallable,
  isHeldBy,
  type LoadedCode,
} from "./loaded-code";
import {
  bareExpression,
  type FunctionNode,
  isFunctionNode,
  isInFunction,
  isReassignable,
  isWithin,
  parametersOf,
  propertyOf,
  type SourceCode,
  textOfName,
} from "./source-code";
import {
  ABSENT,
  anyOf,
  type Arguments,
  type Call,
  EMPTY_SCOPE,
  type FunctionValue,
  nestingOf,
  type Scope,
  scopeKey,
  toValue,
  UNKNOWN_TYPE,
  type Value,
} from "./values";

const MAX_DEPTH = 60;

/** How many arguments a call with a spread is taken to give, each unknown. */
const MAX_ARGUMENTS = 16;

/** How many functions and objects may hold one another before the reader forgets the outer one. */
const MAX_NESTING = 8;

/** The outcome of a search for the code of a function, kept even when it found none. */
interface Resolved {
  found: FunctionValue | undefined;
}

/** Works out what an expression holds, from the source and from the loaded module. */
export class Evaluator {
  private readonly named = new Map<ts.Node, Set<ts.Symbol>>();
  private readonly scopes = new Map<string, Scope>();
  private readonly results = new WeakMap<
    Scope,
    Map<ts.Node, Value | undefined>
  >();
  private readonly functions = new WeakMap<object, Resolved>();
  private readonly code: SourceCode;
  private readonly loaded: LoadedCode;
  private readonly checker: ts.TypeChecker;

  constructor(code: SourceCode, loaded: LoadedCode) {
    this.code = code;
    this.loaded = loaded;
    this.checker = code.checker;
  }

  evaluate(
    expression: ts.Expression,
    scope: Scope,
    depth: number,
  ): Value | undefined {
    if (depth > MAX_DEPTH) {
      return undefined;
    }
    const results =
      this.results.get(scope) ?? new Map<ts.Node, Value | undefined>();
    this.results.set(scope, results);
    if (!results.has(expression)) {
      results.set(expression, undefined);
      results.set(
        expression,
        this.evaluateForm(bareExpression(expression), scope, depth + 1) ??
          this.evaluateType(expression),
      );
    }
    return results.get(expression);
  }

  /** The function a value is, with the variables its code names. */
  asFunction(value: Value | undefined): FunctionValue | undefined {
    if (value?.kind !== "live") {
      return value?.kind === "function" ? value : undefined;
    }
    const known = this.functions.get(value.value);
    if (known) {
      return known.found;
    }
    const found = isCallable(value.value)
      ? this.functionOf(value.value)
      : undefined;
    this.functions.set(value.value, { found });
    return found;
  }

  /** The code of a loaded function, with the variables of the functions around it. */
  private functionOf(callable: Callable): FunctionValue | undefined {
    const position = this.loaded.positionOf(callable);
    const node = position && this.code.functionAt(position);
    if (!node) {
      return undefined;
    }
    const scope = new Map<ts.Symbol, Value>();
    for (const symbol of this.namesIn(node)) {
      const declaration = symbol.declarations?.[0];
      const isCaptured =
        declaration &&
        isInFunction(declaration) &&
        !isWithin(declaration, node);
      const captured = isCaptured
        ? this.capturedValue(callable, symbol)
        : undefined;
      if (captured) {
        scope.set(symbol, captured);
      }
    }
    return { kind: "function", node, scope };
  }

  private capturedValue(
    callable: Callable,
    symbol: ts.Symbol,
  ): Value | undefined {
    if (this.loaded.isLeftOut(callable, symbol.name)) {
      return isReassignable(symbol) ? undefined : ABSENT;
    }
    return toValue(this.loaded.variableOf(callable, symbol.name));
  }

  /** What a call runs, and with what: `callee.call(self, ...args)` runs `callee`. */
  callOf(call: ts.CallExpression, scope: Scope, depth: number): Call {
    const callee = bareExpression(call.expression);
    const spread = call.arguments.findIndex(ts.isSpreadElement);
    const args: Array<Value | undefined> = call.arguments
      .slice(0, spread < 0 ? undefined : spread)
      .map((argument) => this.evaluate(argument, scope, depth));
    if (spread >= 0) {
      args.length = MAX_ARGUMENTS;
    }
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === "call") {
      const target = this.asFunction(
        this.evaluate(callee.expression, scope, depth),
      );
      if (target) {
        return { targets: [target], args: args.slice(1) };
      }
    }
    const callees = ts.isElementAccessExpression(callee)
      ? this.elementsOf(callee, scope, depth)
      : [this.evaluate(callee, scope, depth)];
    const targets = callees.flatMap((value) => this.asFunction(value) ?? []);
    return { targets, args };
  }

  /** What a function returns, for each of its `return` statements. */
  resultOf(
    { node, scope }: FunctionValue,
    args: Arguments,
    depth = 0,
  ): Value | undefined {
    if (depth > MAX_DEPTH) {
      return undefined;
    }
    const bound = this.bind(node, args, scope);
    if (!ts.isBlock(node.body)) {
      return this.evaluate(node.body, bound, depth + 1);
    }
    const returned = returnedBy(node.body).map((expression) =>
      expression ? this.evaluate(expression, bound, depth + 1) : ABSENT,
    );
    return anyOf(returned);
  }

  /** The scope of a function called with the arguments. */
  bind(node: FunctionNode, args: Arguments, scope: Scope): Scope {
    const bound = new Map(scope);
    parametersOf(node).forEach((parameter, index) => {
      if (!parameter.dotDotDotToken) {
        const isLeftOut = index >= args.length && !parameter.initializer;
        this.bindName(parameter, isLeftOut ? ABSENT : args[index], bound);
      }
    });
    return this.shared(bound);
  }

  /** The one scope that stands for all those that hold the same values, so that what it gives is worked out once. */
  private shared(scope: Scope): Scope {
    const key = scopeKey(scope);
    const known = this.scopes.get(key) ?? scope;
    this.scopes.set(key, known);
    return known;
  }

  /** The value of a property of a value. */
  member(
    value: Value | undefined,
    name: string,
    depth: number,
  ): Value | undefined {
    switch (value?.kind) {
      case "request":
      case "body":
        return { kind: value.kind, path: `${value.path}.${name}` };
      case "live":
        return isHeldBy(value.value, name)
          ? toValue(heldBy(value.value, name))
          : ABSENT;
      case "absent":
        return ABSENT;
      case "object":
        return this.memberOfLiteral(value.node, value.scope, name, depth);
      default:
        return undefined;
    }
  }

  /** The keys of an object the code writes out or the module holds, or undefined when one is unknown. */
  keysOf(value: Value | undefined): string[] | undefined {
    if (value?.kind === "live") {
      return Object.keys(value.value);
    }
    if (value?.kind !== "object") {
      return undefined;
    }
    const keys = value.node.properties.map((property) =>
      property.name && !ts.isComputedPropertyName(property.name)
        ? textOfName(property.name)
        : undefined,
    );
    const known = keys.filter((key): key is string => key !== undefined);
    return known.length === keys.length ? known : undefined;
  }

  /** The object an expression names in the loaded module. */
  liveOf(expression: ts.Expression, scope: Scope): object | undefined {
    const bare = bareExpression(expression);
    if (ts.isPropertyAccessExpression(bare)) {
      const owner = this.liveOf(bare.expression, scope);
      const held = owner && toValue(heldBy(owner, bare.name.text));
      if (held?.kind === "live") {
        return held.value;
      }
    }
    const symbol = this.checker.getSymbolAtLocation(
      ts.isPropertyAccessExpression(bare) ? bare.name : bare,
    );
    const known = symbol && (scope.get(symbol) ?? this.moduleValue(symbol));
    return known?.kind === "live" ? known.value : undefined;
  }

  private moduleValue(symbol: ts.Symbol): Value | undefined {
    const variable = this.code.moduleVariableOf(symbol);
    return (
      variable &&
      toValue(this.loaded.moduleVariable(variable.file, variable.name))
    );
  }

  private bindName(
    declaration: ts.ParameterDeclaration | ts.BindingElement,
    given: Value | undefined,
    scope: Map<ts.Symbol, Value>,
  ): void {
    const { name, initializer } = declaration;
    const isGiven = given !== undefined && given.kind !== "absent";
    const value =
      isGiven || !initializer ? given : this.evaluate(initializer, scope, 0);
    if (ts.isIdentifier(name)) {
      const symbol = this.checker.getSymbolAtLocation(name);
      if (symbol && value) {
        scope.set(symbol, value);
      }
    } else if (ts.isObjectBindingPattern(name)) {
      for (const element of name.elements) {
        this.bindName(
          element,
          element.dotDotDotToken
            ? undefined
            : this.member(value, propertyOf(element), 0),
          scope,
        );
      }
    }
  }

  /** A function or an object literal, with what its code names of the scope around it. */
  private closure(
    node: FunctionNode | ts.ObjectLiteralExpression,
    scope: Scope,
  ): Value | undefined {
    const names = scope.size > 0 ? this.namesIn(node) : undefined;
    const kept = names
      ? this.shared(new Map([...scope].filter(([symbol]) => names.has(symbol))))
      : EMPTY_SCOPE;
    const value: Value = ts.isObjectLiteralExpression(node)
      ? { kind: "object", node, scope: kept }
      : { kind: "function", node, scope: kept };
    return nestingOf(value) > MAX_NESTING ? undefined : value;
  }

  /** The names the code uses, and those that the local functions and constants it names use. */
  private namesIn(node: ts.Node): Set<ts.Symbol> {
    const known = this.named.get(node);
    if (known) {
      return known;
    }
    const names = new Set<ts.Symbol>();
    this.named.set(node, names);
    const visit = (child: ts.Node): void => {
      if (ts.isIdentifier(child)) {
        const symbol = ts.isShorthandPropertyAssignment(child.parent)
          ? this.checker.getShorthandAssignmentValueSymbol(child.parent)
          : this.checker.getSymbolAtLocation(child);
        if (symbol && !names.has(symbol)) {
          names.add(symbol);
          const definition = this.code.definitionOfSymbol(symbol);
          if (definition && isInFunction(definition)) {
            this.namesIn(definition).forEach((name) => names.add(name));
          }
        }
      }
      ts.forEachChild(child, visit);
    };
    visit(node);
    return names;
  }

  private memberOfLiteral(
    node: ts.ObjectLiteralExpression,
    scope: Scope,
    name: string,
    depth: number,
  ): Value | undefined {
    for (const property of [...node.properties].reverse()) {
      if (ts.isSpreadAssignment(property)) {
        const spread = this.evaluate(property.expression, scope, depth + 1);
        const found = this.member(spread, name, depth + 1);
        if (found?.kind !== "absent") {
          return found;
        }
      } else if (property.name && textOfName(property.name) === name) {
        return this.valueOfProperty(property, scope, depth + 1);
      }
    }
    return ABSENT;
  }

  private valueOfProperty(
    property: ts.ObjectLiteralElementLike,
    scope: Scope,
    depth: number,
  ): Value | undefined {
    if (ts.isPropertyAssignment(property)) {
      return this.evaluate(property.initializer, scope, depth);
    }
    if (ts.isShorthandPropertyAssignment(property)) {
      const symbol = this.checker.getShorthandAssignmentValueSymbol(property);
      return symbol && this.valueOfSymbol(symbol, scope, depth);
    }
    return isFunctionNode(property) ? this.closure(property, scope) : undefined;
  }

  private valueOfSymbol(
    symbol: ts.Symbol,
    scope: Scope,
    depth: number,
  ): Value | undefined {
    const value =
      scope.get(symbol) ??
      this.valueOfDefinition(symbol, scope, depth) ??
      this.moduleValue(symbol);
    return value?.kind === "literals" && isReassignable(symbol)
      ? undefined
      : value;
  }

  private valueOfDefinition(
    symbol: ts.Symbol,
    scope: Scope,
    depth: number,
  ): Value | undefined {
    const definition = this.code.definitionOfSymbol(symbol);
    if (!definition) {
      return undefined;
    }
    if (ts.isBindingElement(definition)) {
      const { parent } = definition.parent;
      const whole =
        ts.isVariableDeclaration(parent) && parent.initializer
          ? this.evaluate(parent.initializer, scope, depth + 1)
          : undefined;
      return this.member(whole, propertyOf(definition), depth);
    }
    const inner = isInFunction(definition) ? scope : EMPTY_SCOPE;
    if (isFunctionNode(definition)) {
      return this.closure(definition, inner);
    }
    return ts.isExpression(definition) && depth <= MAX_DEPTH
      ? this.evaluateForm(bareExpression(definition), inner, depth + 1)
      : undefined;
  }

  private evaluateForm(
    bare: ts.Expression,
    scope: Scope,
    depth: number,
  ): Value | undefined {
    const evaluate = (expression: ts.Expression) =>
      this.evaluate(expression, scope, depth);
    if (ts.isTemplateExpression(bare)) {
      return textOfTemplate(bare, evaluate);
    }
    if (isFunctionNode(bare) || ts.isObjectLiteralExpression(bare)) {
      return this.closure(bare, scope);
    }
    if (ts.isIdentifier(bare)) {
      const symbol = this.checker.getSymbolAtLocation(bare);
      return symbol && this.valueOfSymbol(symbol, scope, depth);
    }
    if (ts.isPropertyAccessExpression(bare)) {
      const owner = evaluate(bare.expression);
      const symbol = this.checker.getSymbolAtLocation(bare.name);
      return (
        this.member(owner, bare.name.text, depth) ??
        (symbol && this.valueOfSymbol(symbol, scope, depth))
      );
    }
    if (ts.isElementAccessExpression(bare)) {
      return anyOf(this.elementsOf(bare, scope, depth));
    }
    if (ts.isConditionalExpression(bare)) {
      const { condition, whenTrue, whenFalse } = bare;
      const isTrue = truthOfCondition(condition, evaluate);
      return isTrue === undefined
        ? anyOf([whenTrue, whenFalse].map(evaluate))
        : evaluate(isTrue ? whenTrue : whenFalse);
    }
    if (
      ts.isBinaryExpression(bare) &&
      (bare.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
        bare.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    ) {
      return anyOf(valueOfFallback(bare, evaluate));
    }
    if (ts.isCallExpression(bare)) {
      const { targets, args } = this.callOf(bare, scope, depth);
      return anyOf(targets.map((target) => this.resultOf(target, args, depth)));
    }
    return literalOf(bare);
  }

  /** Whether a condition is true or false for every request, or undefined when it depends on one. */
  holds(
    condition: ts.Expression,
    scope: Scope,
    depth: number,
  ): boolean | undefined {
    return truthOfCondition(condition, (expression) =>
      this.evaluate(expression, scope, depth),
    );
  }

  /** What `table[key]` gives, for each value the key can have. */
  private elementsOf(
    { expression, argumentExpression }: ts.ElementAccessExpression,
    scope: Scope,
    depth: number,
  ): Array<Value | undefined> {
    const owner = this.evaluate(expression, scope, depth);
    const known = this.evaluate(argumentExpression, scope, depth);
    const key =
      known?.kind === "literals"
        ? known
        : this.evaluateType(argumentExpression);
    return key?.kind === "literals"
      ? key.values.map((name) => this.member(owner, String(name), depth))
      : [];
  }

  /** What the compiler infers of an expression: its literal values, else its type. */
  private evaluateType(expression: ts.Expression): Value | undefined {
    const inferred = this.checker.getTypeAtLocation(expression);
    const type = this.checker.getAwaitedType(inferred) ?? inferred;
    if (type.flags & UNKNOWN_TYPE || type.getCallSignatures().length > 0) {
      return undefined;
    }
    const members = type.isUnion() ? type.types : [type];
    const values = members.flatMap((member) =>
      member.isStringLiteral() || member.isNumberLiteral()
        ? [member.value]
        : [],
    );
    return values.length === members.length && values.length > 0
      ? { kind: "literals", values }
      : { kind: "typed", type };
  }
}
