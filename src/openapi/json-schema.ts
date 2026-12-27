import type { LiveObject } from "./loaded-code";

export type Json =
  | string
  | number
  | boolean
  | null
  | Json[]
  | JsonObject
  | undefined;

export interface JsonObject {
  [name: string]: Json;
}

/** A JSON Schema object: the keywords the generator writes, and any other a validator writes. */
export interface Schema extends JsonObject {
  $ref?: string;
  type?: string;
  const?: string | number;
  enum?: string[];
  anyOf?: Schema[];
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: Schema | boolean;
}

/** A validator that writes its own JSON Schema, by the Standard JSON Schema interface. */
interface SchemaSource {
  readonly "~standard": {
    readonly jsonSchema: {
      input(options: {
        target: string;
        libraryOptions: { unrepresentable: string };
      }): JsonObject;
    };
  };
}

const DEFINITIONS = "#/$defs/";

/** How a schema refers to itself as a whole. */
export const ROOT_REFERENCE = "#";

export const COMPONENTS = "#/components/schemas/";

function isSchemaSource(value: LiveObject): value is SchemaSource {
  if (!("~standard" in value)) {
    return false;
  }
  const standard = value["~standard"];
  if (
    typeof standard !== "object" ||
    standard === null ||
    !("jsonSchema" in standard)
  ) {
    return false;
  }
  const { jsonSchema } = standard;
  return (
    typeof jsonSchema === "object" &&
    jsonSchema !== null &&
    "input" in jsonSchema &&
    typeof jsonSchema.input === "function"
  );
}

function isText(value: Json): value is string {
  return typeof value === "string";
}

export function isJsonObject(value: Json): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether the schema, or one inside it, refers to the whole schema. */
export function refersToRoot(value: Json): boolean {
  if (Array.isArray(value)) {
    return value.some(refersToRoot);
  }
  return (
    isJsonObject(value) &&
    (value.$ref === ROOT_REFERENCE || Object.values(value).some(refersToRoot))
  );
}

/** What the validator accepts, as the JSON Schema it writes of itself, or undefined when it writes none. */
export function schemaOfValidator(
  validator: LiveObject,
): JsonObject | undefined {
  if (!isSchemaSource(validator)) {
    return undefined;
  }
  try {
    return validator["~standard"].jsonSchema.input({
      target: "draft-2020-12",
      libraryOptions: { unrepresentable: "any" },
    });
  } catch {
    return undefined;
  }
}

/**
 * Copies a schema into the document: a reference to one of its definitions
 * names the component that holds it, and a field with a default value is not
 * required.
 */
function adoptedValue(value: Json, components: Map<string, string>): Json {
  if (Array.isArray(value)) {
    return value.map((item) => adoptedValue(item, components));
  }
  return isJsonObject(value) ? adoptSchema(value, components) : value;
}

/** @param components The component that holds each definition of the schema, by the reference to it */
export function adoptSchema(
  schema: JsonObject,
  components: Map<string, string>,
): Schema {
  const adopted: JsonObject = {};
  for (const [keyword, value] of Object.entries(schema)) {
    adopted[keyword] =
      keyword === "$ref" && isText(value)
        ? (components.get(value) ?? value)
        : adoptedValue(value, components);
  }
  const { properties, required } = adopted;
  if (Array.isArray(required) && isJsonObject(properties)) {
    const defaulted = new Set<Json>(
      Object.entries(properties).flatMap(([name, property]) =>
        isJsonObject(property) && "default" in property ? [name] : [],
      ),
    );
    const needed = required.filter((name) => !defaulted.has(name));
    adopted.required = needed.length > 0 ? needed : undefined;
  }
  return adopted;
}

export function referenceTo(definition: string): string {
  return DEFINITIONS + definition;
}
