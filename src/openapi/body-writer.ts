import type ts from "typescript";

import type { FieldEvidence } from "./facts";
import { type Schema, schemaOfValidator } from "./json-schema";
import { isRecordType, isVacuous, type SchemaWriter } from "./schema-writer";

/** A field of the body, with the fields the code reads inside it. */
interface Field {
  evidence: FieldEvidence | undefined;
  fields: Map<string, Field>;
}

interface WrittenBody {
  schema: Schema;
  /** The paths of the fields whose type the code does not show. */
  untyped: string[];
}

function fieldTree(evidence: ReadonlyMap<string, FieldEvidence>): Field {
  const root: Field = { evidence: evidence.get(""), fields: new Map() };
  for (const [path, found] of evidence) {
    let field = root;
    for (const name of path.split(".").slice(1)) {
      const next = field.fields.get(name) ?? {
        evidence: undefined,
        fields: new Map(),
      };
      field.fields.set(name, next);
      field = next;
    }
    field.evidence = found;
  }
  return root;
}

/** Writes the schema of a body from what the code that reads it shows. */
export class BodyWriter {
  private readonly writer: SchemaWriter;
  private readonly checker: ts.TypeChecker;

  constructor(writer: SchemaWriter, checker: ts.TypeChecker) {
    this.writer = writer;
    this.checker = checker;
  }

  /** The schema of the body, or undefined when the code shows nothing of it. */
  write(evidence: ReadonlyMap<string, FieldEvidence>): WrittenBody | undefined {
    const untyped: string[] = [];
    const schema = this.writeField(fieldTree(evidence), "", untyped);
    return Object.keys(schema).length > 0 ? { schema, untyped } : undefined;
  }

  private writeField(
    { evidence, fields }: Field,
    path: string,
    untyped: string[],
  ): Schema {
    const validated = [...(evidence?.validators ?? [])].flatMap((validator) => {
      const schema = schemaOfValidator(validator);
      return schema ? [this.writer.adopt(schema)] : [];
    });
    if (validated.length > 0) {
      return validated.length === 1 ? validated[0] : { anyOf: validated };
    }
    const types = [...(evidence?.types ?? [])];
    const isObject =
      fields.size > 0 ||
      types.some(
        (type) =>
          isRecordType(type, this.checker) &&
          this.checker
            .getPropertiesOfType(type)
            .some((property) =>
              isVacuous(this.checker.getTypeOfSymbol(property), this.checker),
            ),
      );
    if (isObject) {
      return this.writeFields(types, fields, path, untyped);
    }
    if (types.length === 0) {
      if (path !== "") {
        untyped.push(path.slice(1));
      }
      return {};
    }
    return this.writer.writeAny(types);
  }

  /** An object with the fields the code reads, and those its declared types name. */
  private writeFields(
    types: ts.Type[],
    read: ReadonlyMap<string, Field>,
    path: string,
    untyped: string[],
  ): Schema {
    const fields = new Map(read);
    const declared = types.filter((type) => isRecordType(type, this.checker));
    for (const property of declared.flatMap((type) =>
      this.checker.getPropertiesOfType(type),
    )) {
      const type = this.checker.getTypeOfSymbol(property);
      const known = fields.get(property.name);
      const isKnown =
        known !== undefined &&
        (known.fields.size > 0 ||
          (known.evidence?.types.size ?? 0) > 0 ||
          (known.evidence?.validators.size ?? 0) > 0);
      if (!isKnown) {
        fields.set(property.name, {
          evidence: {
            validators: new Set(),
            types: new Set(isVacuous(type, this.checker) ? [] : [type]),
          },
          fields: new Map(),
        });
      }
    }
    const properties = Object.fromEntries(
      [...fields].map(([name, field]) => [
        name,
        this.writeField(field, `${path}.${name}`, untyped),
      ]),
    );
    return { type: "object", properties };
  }
}
