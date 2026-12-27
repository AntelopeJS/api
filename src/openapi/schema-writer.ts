import ts from "typescript";

import {
  adoptSchema,
  COMPONENTS,
  isJsonObject,
  type JsonObject,
  referenceTo,
  refersToRoot,
  ROOT_REFERENCE,
  type Schema,
} from "./json-schema";

/** The component of a validator that contains itself. */
const ROOT_COMPONENT = "Body";

/** The flags of what `JSON.stringify` leaves out. */
export const NOTHING = ts.TypeFlags.Undefined | ts.TypeFlags.Void;

const SAYS_NOTHING =
  ts.TypeFlags.Any |
  ts.TypeFlags.Unknown |
  ts.TypeFlags.Never |
  ts.TypeFlags.NonPrimitive;

const PRIMITIVE =
  ts.TypeFlags.StringLike |
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.BigIntLike;

function isObject(type: ts.Type): type is ts.ObjectType {
  return (type.flags & ts.TypeFlags.Object) !== 0;
}

/** The primitive a branded type, such as `string & { __brand: "Id" }`, is at run time, else the type. */
export function unbranded(type: ts.Type): ts.Type {
  const primitive = type.isIntersection()
    ? type.types.find(({ flags }) => flags & PRIMITIVE)
    : undefined;
  return primitive ?? type;
}

export function membersOf(type: ts.Type): ts.Type[] {
  return (type.isUnion() ? type.types : [type]).map(unbranded);
}

/** Whether a value of the type is written as an object with its properties. */
export function isRecordType(type: ts.Type, checker: ts.TypeChecker): boolean {
  return (
    (isObject(type) || type.isIntersection()) &&
    unbranded(type) === type &&
    !checker.isArrayType(type) &&
    !checker.isTupleType(type) &&
    type.getProperty("toJSON") === undefined
  );
}

/** Whether the type says nothing of a value besides that it is one, or an object. */
export function isVacuous(type: ts.Type, checker: ts.TypeChecker): boolean {
  const members = membersOf(type).filter(
    ({ flags }) => !(flags & (NOTHING | ts.TypeFlags.Null)),
  );
  return (
    members.length === 0 ||
    members.some((member) => {
      if (member.flags & SAYS_NOTHING) {
        return true;
      }
      const isPlainObject =
        isRecordType(member, checker) &&
        checker.getPropertiesOfType(member).length === 0;
      return (
        isPlainObject &&
        checker
          .getIndexInfosOfType(member)
          .every((index) => index.type.flags & SAYS_NOTHING)
      );
    })
  );
}

/** Writes the JSON Schema of what `JSON.stringify` makes of a value of a type. */
export class SchemaWriter {
  readonly schemas: Record<string, Schema> = {};
  private readonly names = new Map<ts.Type, string>();
  /** The unnamed types being written, inside the component being written. */
  private open = new Set<ts.Type>();
  private readonly checker: ts.TypeChecker;

  constructor(checker: ts.TypeChecker) {
    this.checker = checker;
  }

  write(type: ts.Type): Schema {
    return this.writeAny([type]);
  }

  /** A JSON Schema a validator wrote, its definitions moved to the components. */
  adopt({
    $schema: _dialect,
    $defs: definitions,
    ...schema
  }: JsonObject): Schema {
    const components = new Map<string, string>();
    const held = isJsonObject(definitions) ? Object.entries(definitions) : [];
    const isRecursive = refersToRoot(schema) || refersToRoot(definitions);
    const root = isRecursive ? this.freeName(ROOT_COMPONENT) : undefined;
    if (root !== undefined) {
      this.schemas[root] = {};
      components.set(ROOT_REFERENCE, COMPONENTS + root);
    }
    for (const [name] of held) {
      const component = this.freeName(name);
      this.schemas[component] = {};
      components.set(referenceTo(name), COMPONENTS + component);
    }
    for (const [name, definition] of held) {
      const component = components.get(referenceTo(name));
      if (component && isJsonObject(definition)) {
        this.schemas[component.slice(COMPONENTS.length)] = adoptSchema(
          definition,
          components,
        );
      }
    }
    const adopted = adoptSchema(schema, components);
    if (root === undefined) {
      return adopted;
    }
    this.schemas[root] = adopted;
    return { $ref: COMPONENTS + root };
  }

  /** The schema of a value of any of the types, `undefined` left out. */
  writeAny(types: ts.Type[]): Schema {
    const all = [...new Set(types.flatMap((type) => membersOf(type)))];
    const isAnyText = all.some(({ flags }) => flags & ts.TypeFlags.String);
    const members = all.filter(
      (member) =>
        (member.flags & NOTHING) === 0 &&
        !(isAnyText && member.isStringLiteral()),
    );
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
      return { $ref: COMPONENTS + name };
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
    const around = this.open;
    this.open = new Set();
    this.schemas[name] = this.writeProperties(type);
    this.open = around;
    return name;
  }

  /** A component name no schema has yet, made of the characters OpenAPI allows. */
  private freeName(wanted: string): string {
    const name = wanted.replace(/[^\w.-]/g, "_");
    let free = name;
    for (
      let count = 2;
      Object.prototype.hasOwnProperty.call(this.schemas, free);
      count += 1
    ) {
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
      const isFunction =
        this.checker.getNonNullableType(value).getCallSignatures().length > 0;
      if (isSymbolKeyed || isFunction) {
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
