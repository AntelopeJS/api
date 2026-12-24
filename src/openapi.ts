import type {
  ComputedParameter,
  ParameterSource,
  RouteHandler,
} from "@antelopejs/interface-api";

import { ownEntries } from "./computed-entries";

/** The `info` object of the document, both fields required by OpenAPI. */
export interface OpenApiInfo {
  title: string;
  version: string;
}

const METHODS = [
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
] as const;

type Method = (typeof METHODS)[number];

type Schema = {
  type?: "string" | "array";
  items?: Schema;
};

type Content = Record<string, { schema: Schema }>;

type OpenApiParameter = {
  name: string;
  in: "path" | "query" | "header";
  required: boolean;
  schema: Schema;
};

type Operation = {
  operationId: string;
  tags: string[];
  parameters: OpenApiParameter[];
  requestBody?: { content: Content };
  security?: Record<string, string[]>[];
  responses: Record<string, { description: string; content?: Content }>;
};

type SecurityScheme = { type: "apiKey"; in: "header"; name: string };

/** Something a request or an answer can hold that the document leaves out. */
type Undescribed = { handler: string; location: string; reason: string };

export type OpenApiDocument = {
  openapi: "3.1.1";
  info: { title: string; version: string };
  paths: Record<string, Partial<Record<Method, Operation>>>;
  components: { securitySchemes: Record<string, SecurityScheme> };
  "x-undescribed": Undescribed[];
};

/** OpenAPI ignores a header parameter of this name: only a security scheme describes it. */
const AUTHORIZATION = "authorization";

const AUTHORIZATION_SCHEME = {
  [AUTHORIZATION]: { type: "apiKey", in: "header", name: "Authorization" },
} satisfies Record<string, SecurityScheme>;

const STRING: Schema = { type: "string" };

const STRINGS: Schema = { type: "array", items: STRING };

/** A parameter of a location, delimited as `compileDynamicRoute` delimits it. */
const LOCATION_PARAMETER = /:([a-zA-Z0-9]+)/g;

const PATH_PARAMETER = /\{([a-zA-Z0-9]+)\}/g;

function controllerName(handler: RouteHandler): string {
  return handler.controller.name || "Controller";
}

function handlerName(handler: RouteHandler): string {
  return `${controllerName(handler)}.${handler.callback.name || "anonymous"}`;
}

/** Why no OpenAPI path can stand for the location, or undefined when one can. */
function undescribableLocation(location: string): string | undefined {
  if (location.includes("::")) {
    return "catch-all segment: an OpenAPI path parameter cannot hold a slash";
  }
  const names = Array.from(
    location.matchAll(LOCATION_PARAMETER),
    ([, name]) => name,
  );
  return new Set(names).size === names.length
    ? undefined
    : "the location names a parameter twice";
}

/** What the route's own parameters and its controller's properties read, by the name each has in the handler. */
function computedParameters(
  handler: RouteHandler,
): Array<[string, ComputedParameter]> {
  const own = handler.parameters.flatMap(
    (parameter, index): Array<[string, ComputedParameter]> =>
      parameter?.provider ? [[`parameter ${index}`, parameter]] : [],
  );
  const inherited = ownEntries(handler.properties).map(
    ([key, property]): [string, ComputedParameter] => [
      `property ${String(key)}`,
      property,
    ],
  );
  return [...own, ...inherited];
}

function addSource(operation: Operation, source: ParameterSource): void {
  switch (source.in) {
    case "param":
      return;
    case "body":
      operation.requestBody ??= { content: {} };
      operation.requestBody.content[source.contentType] = { schema: {} };
      return;
    case "response":
      operation.responses["200"].content = {
        [source.contentType]: { schema: STRING },
      };
      return;
    default:
      addNamedSource(operation, source.in, source.name, source.multiple);
  }
}

function addNamedSource(
  operation: Operation,
  location: "query" | "header",
  name: string,
  multiple = false,
): void {
  const key = location === "header" ? name.toLowerCase() : name;
  if (location === "header" && key === AUTHORIZATION) {
    operation.security = [{ [AUTHORIZATION]: [] }, {}];
    return;
  }
  const known = operation.parameters.find(
    (parameter) => parameter.in === location && parameter.name === key,
  );
  if (!known) {
    operation.parameters.push({
      name: key,
      in: location,
      required: false,
      schema: multiple ? STRINGS : STRING,
    });
  } else if (multiple) {
    known.schema = STRINGS;
  }
}

function describeOperation(
  handler: RouteHandler,
  path: string,
  operationId: string,
): Operation {
  const operation: Operation = {
    operationId,
    tags: [controllerName(handler)],
    parameters: Array.from(path.matchAll(PATH_PARAMETER), ([, name]) => ({
      name,
      in: "path",
      required: true,
      schema: STRING,
    })),
    responses: {
      "200": { description: `What ${handlerName(handler)} returns` },
    },
  };
  for (const [, { source }] of computedParameters(handler)) {
    if (source) {
      addSource(operation, source);
    }
  }
  return operation;
}

/**
 * Describes the HTTP routes as an OpenAPI 3.1 document, from what their
 * decorators declared. A decorator holds no TypeScript type, so the schema of
 * a body is empty, which accepts any value, and an answer has none.
 * `x-undescribed` lists the routes and the parameters the document leaves out.
 *
 * @param info Title and version of the document
 * @param handlers Registered handlers, in the order the router tries them
 */
export function describeRoutes(
  info: OpenApiInfo,
  handlers: Iterable<RouteHandler>,
): OpenApiDocument {
  const paths: OpenApiDocument["paths"] = {};
  const undescribed: Undescribed[] = [];
  const pathsByTemplate = new Map<string, string>();
  const nameCounts = new Map<string, number>();

  for (const handler of handlers) {
    if (handler.mode !== "handler" && handler.mode !== "websocket") {
      continue;
    }
    const { location } = handler;
    const name = handlerName(handler);
    const leaveOut = (reason: string) =>
      undescribed.push({ handler: name, location, reason });

    if (handler.mode === "websocket") {
      leaveOut("websocket route");
      continue;
    }
    const method = METHODS.find(
      (known) => known === handler.method.toLowerCase(),
    );
    if (!method) {
      leaveOut(`"${handler.method}" is not an OpenAPI method`);
      continue;
    }
    const reason = undescribableLocation(location);
    if (reason) {
      leaveOut(reason);
      continue;
    }

    const template = location.replace(LOCATION_PARAMETER, "{}");
    const path =
      pathsByTemplate.get(template) ??
      location.replace(LOCATION_PARAMETER, "{$1}");
    pathsByTemplate.set(template, path);
    paths[path] ??= {};
    if (paths[path][method]) {
      continue;
    }

    const count = (nameCounts.get(name) ?? 0) + 1;
    nameCounts.set(name, count);
    paths[path][method] = describeOperation(
      handler,
      path,
      count === 1 ? name : `${name}.${count}`,
    );
    for (const [label, { source }] of computedParameters(handler)) {
      if (!source) {
        leaveOut(`${label}: its decorator does not say what it reads`);
      }
    }
  }

  const readsAuthorization = Object.values(paths)
    .flatMap((operations) => Object.values(operations))
    .some((operation) => operation.security);
  return {
    openapi: "3.1.1",
    info: { title: info.title, version: info.version },
    paths,
    components: {
      securitySchemes: readsAuthorization ? AUTHORIZATION_SCHEME : {},
    },
    "x-undescribed": undescribed,
  };
}
