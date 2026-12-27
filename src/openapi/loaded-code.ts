import { fileURLToPath } from "node:url";
import { type Runtime, Session } from "node:inspector";

/** A position in a loaded script, both numbers from zero. */
export interface CodePosition {
  file: string;
  line: number;
  column: number;
}

export type Callable = (...args: never[]) => void;

/** An object or a function, whatever its members. */
export interface LiveObject {
  toString(): string;
}

/** What a variable of the loaded module holds, when it is a value the generator can use. */
export type LiveValue = string | number | boolean | object | undefined;

/** What V8 knows of a function: where it is declared, and the variables it can reach. */
interface Inspected {
  position: CodePosition | undefined;
  variables: ReadonlyMap<string, Runtime.RemoteObject>;
}

interface ScriptPosition {
  scriptId: string;
  lineNumber: number;
  columnNumber: number;
}

const PROBED = Symbol.for("@antelopejs/api/openapi-probe");

const PROBE = `globalThis[Symbol.for("${PROBED.description}")]`;

const GLOBAL_SCOPE = "Global";

export function isCallable(value: unknown): value is Callable {
  return typeof value === "function";
}

function isLiveValue(value: unknown): value is LiveValue {
  return (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    (typeof value === "object" && value !== null) ||
    typeof value === "function"
  );
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

function isScriptPosition(value: unknown): value is ScriptPosition {
  return (
    typeof value === "object" &&
    value !== null &&
    "scriptId" in value &&
    typeof value.scriptId === "string" &&
    "lineNumber" in value &&
    typeof value.lineNumber === "number" &&
    "columnNumber" in value &&
    typeof value.columnNumber === "number"
  );
}

/** The property an object has under a name, itself or through its class. */
function propertyHeld(
  owner: LiveObject,
  name: PropertyKey,
): PropertyDescriptor | undefined {
  let holder: unknown = owner;
  while (
    (isObject(holder) || isCallable(holder)) &&
    holder !== Object.prototype
  ) {
    const property = Object.getOwnPropertyDescriptor(holder, name);
    if (property) {
      return property;
    }
    holder = Object.getPrototypeOf(holder);
  }
  return undefined;
}

export function isHeldBy(owner: LiveObject, name: PropertyKey): boolean {
  return propertyHeld(owner, name) !== undefined;
}

/** What an object holds under a name, without running a getter. */
export function heldBy(owner: LiveObject, name: PropertyKey): LiveValue {
  const value: unknown = propertyHeld(owner, name)?.value;
  return isLiveValue(value) ? value : undefined;
}

/**
 * The code this process loaded, as V8 knows it. It finds where a function is
 * declared without its name, and reads the variables a closure holds, so a
 * route a library built from options is read as a controller method is.
 */
export class LoadedCode {
  private readonly session = new Session();
  private readonly filesByScript = new Map<string, string>();
  private readonly inspected = new WeakMap<Callable, Inspected>();
  private readonly modules: NodeJS.Dict<NodeJS.Module>;

  /** @param modules The CommonJS module cache, `require.cache` */
  constructor(modules: NodeJS.Dict<NodeJS.Module>) {
    this.modules = modules;
    this.session.connect();
    this.session.on("Debugger.scriptParsed", ({ params }) => {
      if (params.url.startsWith("file:")) {
        this.filesByScript.set(params.scriptId, fileURLToPath(params.url));
      }
    });
    this.session.post("Debugger.enable");
  }

  get files(): string[] {
    return [...new Set(this.filesByScript.values())];
  }

  /** Where the function is declared, or undefined for a native or bound one. */
  positionOf(callable: Callable): CodePosition | undefined {
    return this.inspect(callable).position;
  }

  /** The value of a variable the function can reach from the scopes around it. */
  variableOf(callable: Callable, name: string): LiveValue {
    const variable = this.inspect(callable).variables.get(name);
    return variable && this.valueOf(variable);
  }

  /** Whether the function can reach the variable and it holds `undefined`, as an option left out does. */
  isLeftOut(callable: Callable, name: string): boolean {
    return this.inspect(callable).variables.get(name)?.type === "undefined";
  }

  /** The value of a top-level variable of a loaded file, exported or used by a function it exports. */
  moduleVariable(file: string, name: string): LiveValue {
    const module = heldBy(this.modules, file);
    const exported = isObject(module) ? heldBy(module, "exports") : undefined;
    if (!isObject(exported)) {
      return undefined;
    }
    if (Object.prototype.hasOwnProperty.call(exported, name)) {
      return heldBy(exported, name);
    }
    const insider = Object.keys(exported)
      .map((key) => heldBy(exported, key))
      .filter(isCallable)
      .find((candidate) => this.positionOf(candidate)?.file === file);
    return insider && this.variableOf(insider, name);
  }

  close(): void {
    this.session.disconnect();
  }

  private inspect(callable: Callable): Inspected {
    const known = this.inspected.get(callable);
    if (known) {
      return known;
    }
    let found: Inspected = { position: undefined, variables: new Map() };
    Object.defineProperty(globalThis, PROBED, {
      value: callable,
      configurable: true,
    });
    this.session.post(
      "Runtime.evaluate",
      { expression: PROBE },
      (_error, { result: { objectId } }) => {
        const internals = objectId
          ? this.propertiesOf(objectId).internalProperties
          : undefined;
        const internal = (name: string) =>
          internals?.find((property) => property.name === name)?.value;
        const position: unknown = internal("[[FunctionLocation]]")?.value;
        found = {
          position: isScriptPosition(position)
            ? this.toCodePosition(position)
            : undefined,
          variables: this.variablesIn(internal("[[Scopes]]")?.objectId),
        };
      },
    );
    Reflect.deleteProperty(globalThis, PROBED);
    this.inspected.set(callable, found);
    return found;
  }

  private toCodePosition(position: ScriptPosition): CodePosition | undefined {
    const file = this.filesByScript.get(position.scriptId);
    return file === undefined
      ? undefined
      : { file, line: position.lineNumber, column: position.columnNumber };
  }

  /** The variables of a scope chain, an inner one hiding an outer one of its name. */
  private variablesIn(
    scopesId: string | undefined,
  ): Map<string, Runtime.RemoteObject> {
    const variables = new Map<string, Runtime.RemoteObject>();
    const scopes = scopesId ? this.propertiesOf(scopesId).result : [];
    for (const { value: scope } of scopes) {
      if (!scope?.objectId || scope.description === GLOBAL_SCOPE) {
        continue;
      }
      for (const { name, value } of this.propertiesOf(scope.objectId).result) {
        if (value && !variables.has(name)) {
          variables.set(name, value);
        }
      }
    }
    return variables;
  }

  private propertiesOf(objectId: string): Runtime.GetPropertiesReturnType {
    let properties: Runtime.GetPropertiesReturnType = { result: [] };
    this.session.post(
      "Runtime.getProperties",
      { objectId, ownProperties: true },
      (error, found) => {
        properties = error ? properties : found;
      },
    );
    return properties;
  }

  private valueOf(remote: Runtime.RemoteObject): LiveValue {
    const { objectId } = remote;
    if (!objectId) {
      const value: unknown = remote.value;
      return isLiveValue(value) ? value : undefined;
    }
    this.session.post("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: `function () { ${PROBE} = this; }`,
    });
    const value = heldBy(globalThis, PROBED);
    Reflect.deleteProperty(globalThis, PROBED);
    return value;
  }
}
