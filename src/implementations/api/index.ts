import { GetMetadata } from "@antelopejs/interface-core";
import {
  type ComputedParameter,
  type ControllerClass,
  ControllerMeta,
  type CorsConfig,
  HTTPResult,
  type ParameterModifier,
  type RequestContext,
  type RouteHandler,
  runWithRequestPrincipal,
} from "@antelopejs/interface-api";

import { ownEntries } from "../../computed-entries";
import { getConfig, listenServers, setCorsConfig } from "../../index";
import {
  type RouteCallback,
  type RouteResult,
  registerHandler,
  unregisterHandler,
} from "../../server";
import { type Awaitable, pendingOf } from "../../thenable";

type ComputedValue = ReturnType<ParameterModifier>;

type Controller = ControllerClass<object> & { prototype: object };

type ControllerInstance = InstanceType<Controller>;

type ParameterResolver = (
  context: RequestContextDev,
  controllerInstance: ControllerInstance,
) => Awaitable<ComputedValue>;

interface ComputedPropertyResolver {
  key: PropertyKey;
  resolve: ParameterResolver;
}

interface ControllerPlan {
  controllerClass: Controller;
  cacheKey: object;
  computedProperties: ComputedPropertyResolver[];
}

type HandlerCallback = (...args: ComputedValue[]) => RouteResult;

interface HandlerPlan {
  callback: HandlerCallback;
  controller: ControllerPlan;
  parameters: ParameterResolver[];
}

const BAD_REQUEST_STATUS = 400;
const MALFORMED_REQUEST_PREFIX = "Malformed request";

const classCacheSymbol = Symbol();
const registeredRoutes = new Map<string, RouteHandler>();
const controllerPlans = new WeakMap<Controller, ControllerPlan>();

/** The controllers of one request, each pending while its computed properties resolve. */
type ControllerCache = Map<
  object,
  ControllerInstance | Promise<ControllerInstance>
>;

interface RequestContextDev extends RequestContext {
  [classCacheSymbol]?: ControllerCache;
}

function getControllerCache(context: RequestContextDev): ControllerCache {
  if (!context[classCacheSymbol]) {
    context[classCacheSymbol] = new Map();
  }

  return context[classCacheSymbol];
}

function compileParameter(
  parameter: ComputedParameter | null,
): ParameterResolver {
  if (!parameter?.provider) {
    return () => undefined;
  }

  const { provider } = parameter;
  const modifiers = [...parameter.modifiers];
  if (modifiers.length === 0) {
    return (context, controller) => callProvider(provider, controller, context);
  }

  return (context, controller) =>
    applyModifiers(
      callProvider(provider, controller, context),
      modifiers,
      context,
      controller,
    );
}

function toRequestError(error: RequestContext["error"]) {
  if (!(error instanceof SyntaxError)) {
    return error;
  }
  return new HTTPResult(
    BAD_REQUEST_STATUS,
    `${MALFORMED_REQUEST_PREFIX}: ${error.message}`,
  );
}

function rejectAsRequestError(error: RequestContext["error"]): never {
  throw toRequestError(error);
}

function callProvider(
  provider: NonNullable<ComputedParameter["provider"]>,
  controller: ControllerInstance,
  context: RequestContextDev,
): Awaitable<ComputedValue> {
  try {
    const value = provider.call(controller, context);
    const pending = pendingOf(value);
    return pending ? pending.catch(rejectAsRequestError) : value;
  } catch (error) {
    return rejectAsRequestError(error);
  }
}

function applyModifiers(
  initialValue: Awaitable<ComputedValue>,
  modifiers: ComputedParameter["modifiers"],
  context: RequestContextDev,
  controller: ControllerInstance,
  startIndex = 0,
): Awaitable<ComputedValue> {
  let value = initialValue;
  for (let index = startIndex; index < modifiers.length; index += 1) {
    const pending = pendingOf(value);
    if (pending) {
      return pending.then((resolved) =>
        applyModifiers(resolved, modifiers, context, controller, index),
      );
    }
    value = modifiers[index].call(controller, context, value);
  }
  return pendingOf(value) ?? value;
}

function compileController(
  controllerClass: Controller,
  properties: Record<PropertyKey, ComputedParameter>,
): ControllerPlan {
  const computedProperties = ownEntries(properties).map(([key, parameter]) => ({
    key,
    resolve: compileParameter(parameter),
  }));
  const existingPlan = controllerPlans.get(controllerClass);
  const plan = existingPlan ?? {
    controllerClass,
    cacheKey: controllerClass.prototype,
    computedProperties,
  };
  plan.computedProperties = computedProperties;
  controllerPlans.set(controllerClass, plan);
  return plan;
}

function getControllerPlan(controllerClass: Controller): ControllerPlan {
  const cachedPlan = controllerPlans.get(controllerClass);
  if (cachedPlan) {
    return cachedPlan;
  }

  const metadata = GetMetadata(controllerClass, ControllerMeta);
  return compileController(controllerClass, metadata.computed_props);
}

function isPromiseLike<V>(value: Awaitable<V>): value is PromiseLike<V> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    "then" in value &&
    typeof value.then === "function"
  );
}

function applyComputedProperties(
  controllerInstance: ControllerInstance,
  computedProperties: ComputedPropertyResolver[],
  context: RequestContextDev,
): void | Promise<void> {
  if (computedProperties.length === 0) {
    return;
  }

  const pending: Promise<void>[] = [];
  for (const property of computedProperties) {
    try {
      const value = property.resolve(context, controllerInstance);
      if (isPromiseLike(value)) {
        pending.push(
          Promise.resolve(value).then((resolved) => {
            Object.assign(controllerInstance, { [property.key]: resolved });
          }),
        );
      } else {
        Object.assign(controllerInstance, { [property.key]: value });
      }
    } catch (error) {
      pending.push(Promise.reject(error));
      break;
    }
  }

  if (pending.length > 0) {
    return Promise.all(pending).then(() => undefined);
  }
}

function resolveControllerInstance(
  plan: ControllerPlan,
  context: RequestContextDev,
): ControllerInstance | Promise<ControllerInstance> {
  const controllerCache = getControllerCache(context);
  const cachedController = controllerCache.get(plan.cacheKey);

  if (cachedController) {
    return cachedController;
  }

  const controllerInstance = new plan.controllerClass();
  const computed = applyComputedProperties(
    controllerInstance,
    plan.computedProperties,
    context,
  );
  if (computed) {
    const pending = computed.then(
      () => {
        controllerCache.set(plan.cacheKey, controllerInstance);
        return controllerInstance;
      },
      (error: unknown) => {
        controllerCache.delete(plan.cacheKey);
        throw error;
      },
    );
    controllerCache.set(plan.cacheKey, pending);
    return pending;
  }

  controllerCache.set(plan.cacheKey, controllerInstance);
  return controllerInstance;
}

export async function GetControllerInstance(
  controllerClass: Controller,
  context: RequestContext,
) {
  const plan = getControllerPlan(controllerClass);
  return resolveControllerInstance(plan, context);
}

export async function Listen(): Promise<void> {
  await listenServers();
}

export function GetCorsConfig(): CorsConfig {
  return getConfig().cors ?? {};
}

export function SetCorsConfig(config: CorsConfig): void {
  setCorsConfig(config);
}

interface RouteInfo {
  id: string;
  uri: string;
  method: string;
  mode: "prefix" | "postfix" | "handler" | "monitor" | "websocket";
  priority?: number;
  callbackName: string;
}

/** Calls the route's method under the request principal, when the request has one. */
function callRoute(
  plan: HandlerPlan,
  controllerInstance: ControllerInstance,
  context: RequestContextDev,
  args: ComputedValue[],
): RouteResult {
  const { principal } = context;
  if (!principal) {
    return plan.callback.apply(controllerInstance, args);
  }
  return runWithRequestPrincipal(principal, () =>
    plan.callback.apply(controllerInstance, args),
  );
}

function invokeCallback(
  plan: HandlerPlan,
  controllerInstance: ControllerInstance,
  context: RequestContextDev,
): Awaitable<RouteResult> {
  if (plan.parameters.length === 0) {
    return callRoute(plan, controllerInstance, context, []);
  }
  if (plan.parameters.length === 1) {
    const parameter = plan.parameters[0](context, controllerInstance);
    if (isPromiseLike(parameter)) {
      return Promise.resolve(parameter).then((resolved) =>
        callRoute(plan, controllerInstance, context, [resolved]),
      );
    }
    return callRoute(plan, controllerInstance, context, [parameter]);
  }

  const parameters: Awaitable<ComputedValue>[] = [];
  for (const resolve of plan.parameters) {
    try {
      parameters.push(resolve(context, controllerInstance));
    } catch (error) {
      parameters.push(Promise.reject(error));
      break;
    }
  }
  if (parameters.some(isPromiseLike)) {
    return Promise.all(parameters).then((resolved) =>
      callRoute(plan, controllerInstance, context, resolved),
    );
  }
  return callRoute(plan, controllerInstance, context, parameters);
}

function invokeHandler(
  plan: HandlerPlan,
  context: RequestContextDev,
): Awaitable<RouteResult> {
  const controllerInstance = resolveControllerInstance(
    plan.controller,
    context,
  );
  if (isPromiseLike(controllerInstance)) {
    return Promise.resolve(controllerInstance).then((resolved) =>
      invokeCallback(plan, resolved, context),
    );
  }
  return invokeCallback(plan, controllerInstance, context);
}

function compileHandler(handler: RouteHandler): HandlerPlan {
  const controllerClass: Controller = handler.controller;
  return {
    callback: handler.callback,
    controller: compileController(controllerClass, handler.properties),
    parameters: handler.parameters.map(compileParameter),
  };
}

export const routesProxy = {
  register: (id: string, handler: RouteHandler): void => {
    if (!handler.controller) {
      throw new TypeError(
        `Cannot register ${handler.method.toUpperCase()} ${handler.location}: RouteHandler.controller is required`,
      );
    }
    registeredRoutes.set(id, handler);
    let plan: HandlerPlan | undefined;
    const callback: RouteCallback = (context: RequestContextDev) => {
      plan ??= compileHandler(handler);
      return invokeHandler(plan, context);
    };
    callback.matchedRoute = { id, handler };
    registerHandler(
      `dev/${id}`,
      {
        mode: handler.mode,
        method: handler.method,
        location: handler.location,
        priority: handler.priority,
      },
      callback,
    );
  },
  unregister: (id: string): void => {
    registeredRoutes.delete(id);
    unregisterHandler(`dev/${id}`);
  },
  getRoutes: (): RouteInfo[] => {
    const routes: RouteInfo[] = [];

    registeredRoutes.forEach((handler, id) => {
      routes.push({
        id,
        uri: handler.location,
        method: handler.method,
        mode: handler.mode,
        priority: handler.priority,
        callbackName: handler.callback.name || "anonymous",
      });
    });

    return routes;
  },
};

export const internal = { routesProxy };
