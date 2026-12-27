import type { Schema } from "./json-schema";

/** The `info` object of the document, both fields required by OpenAPI. */
export interface OpenApiInfo {
  title: string;
  version: string;
}

export const METHODS = [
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

export type Content = Record<string, { schema: Schema }>;

export interface OpenApiParameter {
  name: string;
  in: "path" | "query" | "header";
  required: boolean;
  schema: Schema;
}

export interface OpenApiAnswer {
  description: string;
  content?: Content;
}

export interface Operation {
  operationId: string;
  tags: string[];
  parameters: OpenApiParameter[];
  requestBody?: { required: boolean; content: Content };
  security?: Record<string, string[]>[];
  responses: Record<string, OpenApiAnswer>;
}

type SecurityScheme =
  | { type: "http"; scheme: "bearer" }
  | { type: "apiKey"; in: "header"; name: "Authorization" };

export const SECURITY_SCHEMES = {
  bearer: { type: "http", scheme: "bearer" },
  authorization: { type: "apiKey", in: "header", name: "Authorization" },
} as const satisfies Record<string, SecurityScheme>;

/** Something a request or an answer can hold that the document leaves out. */
export interface Undescribed {
  handler: string;
  location: string;
  reason: string;
}

export interface OpenApiDocument {
  openapi: "3.1.1";
  info: OpenApiInfo;
  paths: Record<string, Partial<Record<Method, Operation>>>;
  components: {
    schemas: Record<string, Schema>;
    securitySchemes: Record<string, SecurityScheme>;
  };
  "x-undescribed": Undescribed[];
}

export const JSON_TYPE = "application/json";

export const TEXT_TYPE = "text/plain";

export const STRING: Schema = { type: "string" };
