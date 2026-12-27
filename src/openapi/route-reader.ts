import type {
  ComputedParameter,
  ParameterSource,
  RouteHandler,
} from "@antelopejs/interface-api";

import type { Tracer } from "./trace";
import type { Evaluator } from "./evaluator";
import type { Callable } from "./loaded-code";
import { ownEntries } from "../computed-entries";
import { addFacts, emptyFacts, type Facts } from "./facts";
import {
  BODY,
  type FunctionValue,
  REQUEST,
  toValue,
  type Value,
} from "./values";

/** A route, with all that its code does. */
export interface ReadRoute {
  handler: RouteHandler;
  callback: FunctionValue | undefined;
  facts: Facts;
  sources: ParameterSource[];
  /** What stays unknown of the route, and why. */
  unread: string[];
}

interface ReadParameter {
  label: string;
  parameter: ComputedParameter;
  facts: Facts;
}

/** The methods that stand for every method, as the route table reads them. */
const ANY_METHOD = new Set(["", "*", "any"]);

/** Whether a middleware location covers the location of a route. */
function covers(middleware: RouteHandler, handler: RouteHandler): boolean {
  const method = middleware.method.toLowerCase();
  const isSameMethod =
    ANY_METHOD.has(method) || method === handler.method.toLowerCase();
  const [prefix, location] = [middleware, handler].map((route) =>
    route.location.split("/").filter((part) => part),
  );
  return (
    isSameMethod &&
    prefix.length <= location.length &&
    prefix.every(
      (part, index) => part.startsWith(":") || part === location[index],
    )
  );
}

/** Reads the code of a route: its handler, its decorated parameters and the middlewares around it. */
export class RouteReader {
  private readonly handlers: RouteHandler[];
  private readonly evaluator: Evaluator;
  private readonly tracer: Tracer;

  constructor(handlers: RouteHandler[], evaluator: Evaluator, tracer: Tracer) {
    this.handlers = handlers;
    this.evaluator = evaluator;
    this.tracer = tracer;
  }

  read(handler: RouteHandler): ReadRoute {
    const callback = this.functionOf(handler.callback);
    const parameters = this.readParameters(handler);
    const own = callback
      ? this.tracer.trace(
          callback,
          handler.parameters.map((parameter) => this.valueOf(parameter)),
        )
      : emptyFacts();
    const facts = emptyFacts();
    addFacts(facts, own);
    parameters.forEach((parameter) => addFacts(facts, parameter.facts));
    addFacts(facts, this.middlewareFacts(handler));
    return {
      handler,
      callback,
      facts,
      sources: [
        ...parameters.flatMap(({ parameter: { source } }) =>
          source ? [source] : [],
        ),
        ...this.middlewareReads(handler),
      ],
      unread: [
        ...[...own.unread].map((reason) => `handler: ${reason}`),
        ...parameters.flatMap(({ label, facts: { unread } }) =>
          [...unread].map((reason) => `${label}: ${reason}`),
        ),
      ],
    };
  }

  private functionOf(callable: Callable): FunctionValue | undefined {
    return this.evaluator.asFunction(toValue(callable));
  }

  /** What a decorated parameter holds, when the code of its provider says it. */
  private valueOf(parameter: ComputedParameter | null): Value | undefined {
    if (!parameter?.provider || parameter.modifiers.length > 0) {
      return undefined;
    }
    if (parameter.source?.in === "body") {
      return BODY;
    }
    const provider = this.functionOf(parameter.provider);
    return provider && this.evaluator.resultOf(provider, [REQUEST]);
  }

  /** What each decorated parameter, and each property of the controller, does to get its value. */
  private readParameters(handler: RouteHandler): ReadParameter[] {
    const own = handler.parameters.map(
      (parameter, index): [string, ComputedParameter | null] => [
        `parameter ${index}`,
        parameter,
      ],
    );
    const inherited = ownEntries(handler.properties).map(
      ([key, property]): [string, ComputedParameter] => [
        `property ${String(key)}`,
        property,
      ],
    );
    return [...own, ...inherited].flatMap(([label, parameter]) =>
      parameter?.provider
        ? [{ label, parameter, facts: this.parameterFacts(parameter) }]
        : [],
    );
  }

  private parameterFacts(parameter: ComputedParameter): Facts {
    const facts = emptyFacts();
    const [provider, ...modifiers] = [
      ...(parameter.provider ? [parameter.provider] : []),
      ...parameter.modifiers,
    ].map((step) => this.functionOf(step));
    if (provider) {
      const { reads, unread, ...rest } = this.tracer.trace(provider, [REQUEST]);
      const isDeclared = parameter.source !== undefined;
      addFacts(facts, {
        ...emptyFacts(),
        ...rest,
        ...(!isDeclared && { reads, unread }),
      });
    } else if (!parameter.source) {
      facts.unread.add("its code was not found");
    }
    const previous = parameter.source?.in === "body" ? BODY : undefined;
    for (const modifier of modifiers) {
      if (modifier) {
        addFacts(facts, this.tracer.trace(modifier, [REQUEST, previous]));
      }
    }
    return facts;
  }

  /** The prefix and postfix handlers that run around a route. */
  private middlewaresOf(handler: RouteHandler): RouteHandler[] {
    return this.handlers.filter(
      (middleware) =>
        (middleware.mode === "prefix" || middleware.mode === "postfix") &&
        covers(middleware, handler),
    );
  }

  /** The query parameters and headers that the middlewares around a route declare. */
  private middlewareReads(handler: RouteHandler): ParameterSource[] {
    return this.middlewaresOf(handler).flatMap((middleware) =>
      this.readParameters(middleware).flatMap(({ parameter: { source } }) =>
        source?.in === "query" || source?.in === "header" ? [source] : [],
      ),
    );
  }

  /** What the prefix and postfix handlers around a route do. */
  private middlewareFacts(handler: RouteHandler): Facts {
    const facts = emptyFacts();
    for (const middleware of this.middlewaresOf(handler)) {
      const callback = this.functionOf(middleware.callback);
      if (callback) {
        const args = middleware.parameters.map((parameter) =>
          this.valueOf(parameter),
        );
        addFacts(facts, this.tracer.trace(callback, args));
        this.readParameters(middleware).forEach((parameter) =>
          addFacts(facts, parameter.facts),
        );
      }
    }
    return facts;
  }
}
