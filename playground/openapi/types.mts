import ts from "typescript";

/** A JSON Schema object, the part of it this script writes. */
export interface Schema {
  $ref?: string;
  type?: string;
  const?: string | number;
  enum?: string[];
  anyOf?: Schema[];
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: Schema;
}

interface Media {
  schema: Schema;
}

interface Operation {
  operationId: string;
  requestBody?: { required?: boolean; content: Record<string, Media> };
  responses: Record<
    string,
    { description: string; content?: Record<string, Media> }
  >;
}

/** The document `@antelopejs/api` serves, the part of it this script reads. */
export interface Document {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas?: Record<string, Schema> };
}

/** How many bodies and answers got a schema, of those the document has. */
export interface Coverage {
  operations: number;
  bodies: number;
  typedBodies: number;
  typedAnswers: number;
  untyped: string[];
}

const JSON_TYPE = "application/json";

const NOTHING = ts.TypeFlags.Undefined | ts.TypeFlags.Void;

const ANYTHING = ts.TypeFlags.Any | ts.TypeFlags.Unknown;

function isObject(type: ts.Type): type is ts.ObjectType {
  return (type.flags & ts.TypeFlags.Object) !== 0;
}

function membersOf(type: ts.Type): ts.Type[] {
  return type.isUnion() ? type.types : [type];
}

/** Writes the JSON Schema of what `JSON.stringify` makes of a value of a type. */
class SchemaWriter {
  readonly schemas: Record<string, Schema> = {};
  private readonly names = new Map<ts.Type, string>();
  private readonly open = new Set<ts.Type>();
  private readonly checker: ts.TypeChecker;

  constructor(checker: ts.TypeChecker) {
    this.checker = checker;
  }

  write(type: ts.Type): Schema {
    return this.writeAny(membersOf(type));
  }

  /** The schema of a value of any of the types, `undefined` left out. */
  writeAny(types: ts.Type[]): Schema {
    const members = types.filter((member) => (member.flags & NOTHING) === 0);
    const texts = members.flatMap((member) =>
      member.isStringLiteral() ? [member.value] : [],
    );
    const isBoolean = members.some(
      (member) => member.flags & ts.TypeFlags.BooleanLiteral,
    );
    const others = members.filter(
      (member) =>
        !member.isStringLiteral() &&
        (member.flags & ts.TypeFlags.BooleanLiteral) === 0,
    );
    const schemas = [
      ...(texts.length > 0 ? [{ type: "string", enum: texts }] : []),
      ...(isBoolean ? [{ type: "boolean" }] : []),
      ...others.map((member) => this.writeMember(member)),
    ];
    if (schemas.length === 0) {
      return {};
    }
    return schemas.length === 1 ? schemas[0] : { anyOf: schemas };
  }

  private writeMember(type: ts.Type): Schema {
    if (type.isNumberLiteral()) {
      return { type: "number", const: type.value };
    }
    if (type.flags & ts.TypeFlags.StringLike) {
      return { type: "string" };
    }
    if (type.flags & ts.TypeFlags.NumberLike) {
      return { type: "number" };
    }
    if (type.flags & ts.TypeFlags.BooleanLike) {
      return { type: "boolean" };
    }
    if (type.flags & ts.TypeFlags.Null) {
      return { type: "null" };
    }
    if (!isObject(type) && !type.isIntersection()) {
      return {};
    }
    return this.writeObject(type);
  }

  /** An unnamed type that contains itself, such as a JSON value alias, is `{}` where it recurs. */
  private writeObject(type: ts.Type): Schema {
    if (this.open.has(type)) {
      return {};
    }
    const name = this.nameOf(type);
    if (name !== undefined) {
      return { $ref: `#/components/schemas/${name}` };
    }
    this.open.add(type);
    const schema = this.writeStructure(type);
    this.open.delete(type);
    return schema;
  }

  private writeStructure(type: ts.Type): Schema {
    if (this.checker.isArrayType(type) || this.checker.isTupleType(type)) {
      const element = this.checker.getIndexTypeOfType(
        type,
        ts.IndexKind.Number,
      );
      return { type: "array", items: element ? this.write(element) : {} };
    }
    const toJson = type.getProperty("toJSON");
    if (toJson) {
      const [signature] = this.checker
        .getTypeOfSymbol(toJson)
        .getCallSignatures();
      return this.write(signature.getReturnType());
    }
    return this.writeProperties(type);
  }

  /** The component that holds the type, written on first use, or undefined for a type to write in place. */
  private nameOf(type: ts.Type): string | undefined {
    const known = this.names.get(type);
    const symbol = type.aliasSymbol ?? type.symbol;
    const isNamed =
      type.aliasSymbol !== undefined ||
      (type.symbol?.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.Class)) >
        0;
    const isStructural =
      this.checker.isArrayType(type) ||
      this.checker.isTupleType(type) ||
      type.getProperty("toJSON") !== undefined;
    if (known !== undefined || !isNamed || isStructural) {
      return known;
    }
    const name = this.freeName(symbol.name);
    this.names.set(type, name);
    this.schemas[name] = {};
    this.schemas[name] = this.writeProperties(type);
    return name;
  }

  private freeName(name: string): string {
    let free = name;
    for (let count = 2; Object.hasOwn(this.schemas, free); count += 1) {
      free = `${name}${count}`;
    }
    return free;
  }

  private writeProperties(type: ts.Type): Schema {
    const properties: Record<string, Schema> = {};
    const required: string[] = [];
    for (const property of this.checker.getPropertiesOfType(type)) {
      const value = this.checker.getTypeOfSymbol(property);
      const isSymbolKeyed = property.escapedName.toString().startsWith("__@");
      if (isSymbolKeyed || value.getCallSignatures().length > 0) {
        continue;
      }
      properties[property.name] = this.write(value);
      const isOptional =
        (property.flags & ts.SymbolFlags.Optional) !== 0 ||
        membersOf(value).some((member) => member.flags & NOTHING);
      if (!isOptional) {
        required.push(property.name);
      }
    }
    const [index] = this.checker.getIndexInfosOfType(type);
    return {
      type: "object",
      ...(Object.keys(properties).length > 0 && { properties }),
      ...(required.length > 0 && { required }),
      ...(index && { additionalProperties: this.write(index.type) }),
    };
  }
}

/**
 * The methods of the project's classes by `Class.method`, the `operationId`
 * the document gives a route. A name that two classes share holds undefined:
 * the document cannot tell which of them it describes.
 */
function methodsByOperation(
  program: ts.Program,
): Map<string, ts.MethodDeclaration | undefined> {
  const methods = new Map<string, ts.MethodDeclaration | undefined>();
  const visit = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node) && node.name) {
      for (const member of node.members) {
        if (ts.isMethodDeclaration(member)) {
          const name = `${node.name.text}.${member.name.getText()}`;
          methods.set(name, methods.has(name) ? undefined : member);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const file of program.getSourceFiles()) {
    if (!file.isDeclarationFile) {
      visit(file);
    }
  }
  return methods;
}

/** The parameter `@JSONBody()` alone fills: a modifier stacked on it changes the type, so the declared one is not the sent one. */
function jsonBodyOf(
  method: ts.MethodDeclaration,
): ts.ParameterDeclaration | undefined {
  return method.parameters.find((parameter) => {
    const decorators = ts.getDecorators(parameter) ?? [];
    return (
      decorators.length === 1 && decorators[0].getText().startsWith("@JSONBody")
    );
  });
}

function programOf(tsconfigPath: string): ts.Program {
  const parsed = ts.getParsedCommandLineOfConfigFile(tsconfigPath, undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: ({ messageText }) => {
      throw new Error(ts.flattenDiagnosticMessageText(messageText, "\n"));
    },
  });
  if (!parsed) {
    throw new Error(`No TypeScript project at ${tsconfigPath}`);
  }
  return ts.createProgram(parsed.fileNames, parsed.options);
}

/**
 * Fills the empty schemas of the document from the TypeScript source of the
 * routes: the type of each `@JSONBody()` parameter, and what each method
 * returns. An `HTTPResult` keeps no type, so its body stays undescribed.
 *
 * @param document Document to fill, changed in place
 * @param tsconfigPath The `tsconfig.json` of the module that declares the routes
 */
export function fillTypes(document: Document, tsconfigPath: string): Coverage {
  const program = programOf(tsconfigPath);
  const checker = program.getTypeChecker();
  const writer = new SchemaWriter(checker);
  const methods = methodsByOperation(program);
  const operations = Object.values(document.paths).flatMap((path) =>
    Object.values(path),
  );
  const coverage: Coverage = {
    operations: operations.length,
    bodies: 0,
    typedBodies: 0,
    typedAnswers: 0,
    untyped: [],
  };

  for (const { operationId, requestBody, responses } of operations) {
    const method = methods.get(operationId);
    const body = method && jsonBodyOf(method);
    if (requestBody) {
      coverage.bodies += 1;
      const type = body && checker.getTypeAtLocation(body);
      if (type && !(type.flags & ANYTHING)) {
        coverage.typedBodies += 1;
        requestBody.required = !membersOf(type).some(
          (member) => member.flags & NOTHING,
        );
        requestBody.content[JSON_TYPE] = { schema: writer.write(type) };
      } else {
        coverage.untyped.push(`${operationId}: body`);
      }
    }

    const signature = method && checker.getSignatureFromDeclaration(method);
    const returned =
      signature && checker.getAwaitedType(signature.getReturnType());
    const answers = returned ? membersOf(returned) : [];
    const values = answers.filter(
      (member) => member.symbol?.name !== "HTTPResult",
    );
    const isTyped =
      responses["200"].content !== undefined ||
      (values.length > 0 && !values.some((member) => member.flags & ANYTHING));
    if (!isTyped) {
      coverage.untyped.push(`${operationId}: answer`);
      continue;
    }
    coverage.typedAnswers += 1;
    const sent = values.filter((member) => (member.flags & NOTHING) === 0);
    if (responses["200"].content || sent.length === 0) {
      continue;
    }
    const isText = sent.every(
      (member) => member.flags & ts.TypeFlags.StringLike,
    );
    responses["200"].content = {
      [isText ? "text/plain" : JSON_TYPE]: { schema: writer.writeAny(sent) },
    };
  }
  document.components.schemas = writer.schemas;
  return coverage;
}
