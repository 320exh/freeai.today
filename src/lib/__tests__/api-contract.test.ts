import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GET as getFreeModelsRoute } from "@/app/api/models/free/route";
import { GET as getModel } from "@/app/api/models/[id]/route";
import { GET as getProviders } from "@/app/api/providers/route";
import { GET as getProviderFreeModels } from "@/app/api/providers/[id]/free-models/route";
import { GET as getHarnessFreeModels } from "@/app/api/harnesses/[id]/free-models/route";
import { GET as getChanges } from "@/app/api/changes/route";
import {
  getAllHarnesses,
  getAllProviders,
  getAvailability,
  getFreeModels,
  getHarnessCompat,
} from "@/lib/queries";

type JsonSchema = {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  additionalProperties?: boolean | JsonSchema;
  unevaluatedProperties?: boolean | JsonSchema;
  allOf?: JsonSchema[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
};

type ApiResponse = {
  description: string;
  content?: {
    "application/json"?: {
      schema?: JsonSchema;
    };
  };
};

type OpenApiDocument = {
  openapi: string;
  info: { title: string; version: string };
  servers: { url: string }[];
  paths: Record<
    string,
    {
      get?: {
        operationId: string;
        parameters?: Record<string, unknown>[];
        responses: Record<string, ApiResponse>;
      };
    }
  >;
  components: {
    schemas: Record<string, JsonSchema>;
  };
};

const documentPath = new URL("../../../public/openapi.yaml", import.meta.url);
const openapi = JSON.parse(readFileSync(documentPath, "utf8")) as OpenApiDocument;

const EXPECTED_PATHS = [
  "/changes",
  "/harnesses/{id}/free-models",
  "/models/free",
  "/models/{id}",
  "/providers",
  "/providers/{id}/free-models",
];

function resolveRef(ref: string): JsonSchema {
  const prefix = "#/components/schemas/";
  if (!ref.startsWith(prefix)) {
    throw new Error(`Unsupported OpenAPI reference: ${ref}`);
  }
  const schema = openapi.components.schemas[ref.slice(prefix.length)];
  if (!schema) throw new Error(`Unknown OpenAPI schema reference: ${ref}`);
  return schema;
}

function schemaProperties(schema: JsonSchema, seen = new Set<JsonSchema>()): Set<string> {
  if (seen.has(schema)) return new Set();
  seen.add(schema);

  const properties = new Set(Object.keys(schema.properties ?? {}));
  if (schema.$ref) {
    for (const property of schemaProperties(resolveRef(schema.$ref), seen)) properties.add(property);
  }
  for (const branch of schema.allOf ?? []) {
    for (const property of schemaProperties(branch, seen)) properties.add(property);
  }
  return properties;
}

function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case "null":
      return value === null;
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value);
    case "array":
      return Array.isArray(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    default:
      throw new Error(`Unsupported OpenAPI schema type: ${type}`);
  }
}

function validateValue(
  value: unknown,
  schema: JsonSchema,
  path: string,
  errors: string[],
): void {
  if (schema.$ref) {
    validateValue(value, resolveRef(schema.$ref), path, errors);
    return;
  }

  for (const branch of schema.allOf ?? []) {
    validateValue(value, branch, path, errors);
  }

  const types = schema.type === undefined
    ? []
    : Array.isArray(schema.type)
      ? schema.type
      : [schema.type];
  if (types.length && !types.some((type) => matchesType(value, type))) {
    errors.push(`${path} must be ${types.join(" or ")}`);
    return;
  }

  if (schema.enum && !schema.enum.some((candidate) => Object.is(candidate, value))) {
    errors.push(`${path} must be one of ${schema.enum.join(", ")}`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path} is below minimum`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path} is above maximum`);
  }
  if (typeof value === "string" && schema.minLength !== undefined && value.length < schema.minLength) {
    errors.push(`${path} is shorter than minLength`);
  }

  if (Array.isArray(value) && schema.items) {
    value.forEach((item, index) => validateValue(item, schema.items!, `${path}[${index}]`, errors));
  }

  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (!(key in record)) errors.push(`${path}.${key} is required`);
    }
    for (const [key, propertySchema] of Object.entries(schema.properties ?? {})) {
      if (key in record) validateValue(record[key], propertySchema, `${path}.${key}`, errors);
    }

    if (schema.additionalProperties === false) {
      const known = new Set(Object.keys(schema.properties ?? {}));
      for (const key of Object.keys(record)) {
        if (!known.has(key)) errors.push(`${path}.${key} is not declared`);
      }
    } else if (typeof schema.additionalProperties === "object") {
      const known = new Set(Object.keys(schema.properties ?? {}));
      for (const [key, propertyValue] of Object.entries(record)) {
        if (!known.has(key)) {
          validateValue(propertyValue, schema.additionalProperties, `${path}.${key}`, errors);
        }
      }
    }

    if (schema.unevaluatedProperties === false) {
      const known = schemaProperties(schema);
      for (const key of Object.keys(record)) {
        if (!known.has(key)) errors.push(`${path}.${key} is not declared`);
      }
    } else if (typeof schema.unevaluatedProperties === "object") {
      const known = schemaProperties(schema);
      for (const [key, propertyValue] of Object.entries(record)) {
        if (!known.has(key)) {
          validateValue(propertyValue, schema.unevaluatedProperties, `${path}.${key}`, errors);
        }
      }
    }
  }
}

function validateSchemaDefinition(
  schema: JsonSchema,
  path: string,
  errors: string[],
  seen = new Set<JsonSchema>(),
): void {
  if (seen.has(schema)) return;
  seen.add(schema);

  const allowedKeywords = new Set([
    "$ref",
    "type",
    "enum",
    "required",
    "properties",
    "items",
    "additionalProperties",
    "unevaluatedProperties",
    "allOf",
    "minimum",
    "maximum",
    "minLength",
    "description",
    "default",
  ]);
  for (const keyword of Object.keys(schema)) {
    if (!allowedKeywords.has(keyword)) errors.push(`${path}: unsupported schema keyword ${keyword}`);
  }
  const types = schema.type === undefined
    ? []
    : Array.isArray(schema.type)
      ? schema.type
      : [schema.type];
  const validTypes = new Set(["null", "boolean", "object", "array", "number", "integer", "string"]);
  if (types.some((type) => !validTypes.has(type))) errors.push(`${path}: invalid JSON Schema type`);
  if (types.length !== new Set(types).size) errors.push(`${path}: duplicate JSON Schema type`);
  if (schema.enum?.length === 0) errors.push(`${path}: enum must not be empty`);
  const availableProperties = schemaProperties(schema);
  for (const required of schema.required ?? []) {
    if (!availableProperties.has(required)) errors.push(`${path}: required property ${required} is not defined`);
  }
  if (schema.properties && !types.includes("object")) {
    errors.push(`${path}: properties requires an object type`);
  }
  if (schema.items && !types.includes("array")) {
    errors.push(`${path}: items requires an array type`);
  }

  if (schema.$ref) {
    try {
      validateSchemaDefinition(resolveRef(schema.$ref), schema.$ref, errors, seen);
    } catch (error) {
      errors.push(`${path}: ${(error as Error).message}`);
    }
  }
  for (const propertySchema of Object.values(schema.properties ?? {})) {
    validateSchemaDefinition(propertySchema, `${path}.properties`, errors, seen);
  }
  if (schema.items) validateSchemaDefinition(schema.items, `${path}.items`, errors, seen);
  if (typeof schema.additionalProperties === "object") {
    validateSchemaDefinition(schema.additionalProperties, `${path}.additionalProperties`, errors, seen);
  }
  if (typeof schema.unevaluatedProperties === "object") {
    validateSchemaDefinition(schema.unevaluatedProperties, `${path}.unevaluatedProperties`, errors, seen);
  }
  for (const [index, branch] of (schema.allOf ?? []).entries()) {
    validateSchemaDefinition(branch, `${path}.allOf[${index}]`, errors, seen);
  }
}

async function expectResponseContract(
  path: string,
  response: Response,
  status = 200,
): Promise<unknown> {
  const operation = openapi.paths[path]?.get;
  expect(operation, `Missing GET operation for ${path}`).toBeDefined();
  const contract = operation!.responses[String(status)];
  expect(contract, `Missing ${status} response for ${path}`).toBeDefined();
  const responseSchema = contract.content?.["application/json"]?.schema;
  expect(responseSchema, `Missing JSON schema for ${path} ${status}`).toBeDefined();
  expect(response.status).toBe(status);
  expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/i);
  if (status === 200) {
    expect(response.headers.get("Cache-Control")).toBe(
      "public, max-age=60, stale-while-revalidate=300",
    );
    expect(response.headers.get("ETag")).toMatch(/^W\/"[A-Za-z0-9_-]+"$/);
  } else {
    expect(response.headers.get("Cache-Control")).toBeNull();
    expect(response.headers.get("ETag")).toBeNull();
  }

  const value: unknown = await response.json();
  const errors: string[] = [];
  validateValue(value, responseSchema!, "$", errors);
  expect(errors, `Contract violations for ${path}:\n${errors.join("\n")}`).toEqual([]);
  return value;
}

describe("public API OpenAPI contract", () => {
  it("is a valid, self-contained OpenAPI 3.1 document for only the six public GET routes", () => {
    const errors: string[] = [];
    expect(openapi.openapi).toBe("3.1.0");
    expect(openapi.info.title).toBe("FreeAI.today Public API");
    expect(openapi.info.version).toBeTruthy();
    expect(openapi.servers.map((server) => server.url)).toContain("/api");
    expect(Object.keys(openapi.paths).sort()).toEqual(EXPECTED_PATHS);

    const operationIds = new Set<string>();
    for (const [path, pathItem] of Object.entries(openapi.paths)) {
      const methods = Object.keys(pathItem);
      expect(methods).toEqual(["get"]);
      const operation = pathItem.get!;
      expect(operation.operationId).toBeTruthy();
      expect(operationIds.has(operation.operationId)).toBe(false);
      operationIds.add(operation.operationId);
      expect(operation.responses["200"]?.content?.["application/json"]?.schema).toBeDefined();
      for (const [index, parameter] of (operation.parameters ?? []).entries()) {
        expect(parameter).toHaveProperty("name");
        expect(["path", "query"]).toContain(parameter.in);
        if (parameter.in === "path") expect(parameter.required).toBe(true);
        const schema = parameter.schema as JsonSchema | undefined;
        expect(schema, `Missing schema for ${path} parameter ${String(parameter.name)}`).toBeDefined();
        if (schema) validateSchemaDefinition(schema, `${path}.parameters[${index}]`, errors);
      }
      for (const response of Object.values(operation.responses)) {
        const schema = response.content?.["application/json"]?.schema;
        if (schema) validateSchemaDefinition(schema, `${path}.response`, errors);
      }
    }
    for (const [name, schema] of Object.entries(openapi.components.schemas)) {
      validateSchemaDefinition(schema, `components.schemas.${name}`, errors);
    }

    expect(errors).toEqual([]);
  });

  it("documents the strict model-wide no-payment-method filter rule", () => {
    const operation = openapi.paths["/models/free"]?.get;
    const noPayment = operation?.parameters?.find((parameter) => parameter.name === "noPayment");

    expect(noPayment?.description).toContain("every active free-access route evaluated for that model");
    expect(noPayment?.description).toContain("known payment-method requirement of `not_required`");
    expect(noPayment?.description).toContain("Any required or unknown route excludes it");
  });

  it("matches real seeded responses from all six public GET endpoints", async () => {
    const freeModels = getFreeModels();
    const free = freeModels[0];
    const model = free;
    const providerId = free?.routes[0]?.provider.id ?? getAvailability({ activeOnly: true }).find((availability) =>
      ["available", "limited", "degraded", "temporarily_free"].includes(availability.status),
    )?.providerId;
    const provider = getAllProviders().find((item) => item.id === providerId);
    const harnessId = getHarnessCompat().find((compat) => compat.freeStatus === "free")?.harnessId;
    const harness = getAllHarnesses().find((item) => item.id === harnessId);
    if (!free || !model || !provider || !harness) {
      throw new Error("The seeded database is missing a free model, provider, or harness fixture.");
    }

    await expectResponseContract(
      "/models/free",
      await getFreeModelsRoute(new Request("https://example.test/api/models/free")),
    );
    await expectResponseContract(
      "/models/{id}",
      await getModel(
        new Request(`https://example.test/api/models/${encodeURIComponent(model.id)}`),
        { params: Promise.resolve({ id: model.id }) },
      ),
    );
    await expectResponseContract(
      "/providers",
      await getProviders(new Request("https://example.test/api/providers")),
    );
    const providerBody = await expectResponseContract(
      "/providers/{id}/free-models",
      await getProviderFreeModels(
        new Request(`https://example.test/api/providers/${encodeURIComponent(provider.id)}/free-models`),
        { params: Promise.resolve({ id: provider.id }) },
      ),
    );
    expect((providerBody as { count: number }).count).toBeGreaterThan(0);
    const harnessBody = await expectResponseContract(
      "/harnesses/{id}/free-models",
      await getHarnessFreeModels(
        new Request(`https://example.test/api/harnesses/${encodeURIComponent(harness.id)}/free-models`),
        { params: Promise.resolve({ id: harness.id }) },
      ),
    );
    expect((harnessBody as { count: number }).count).toBeGreaterThan(0);
    await expectResponseContract(
      "/changes",
      await getChanges(new Request("https://example.test/api/changes")),
    );
  });

  it("documents and validates not-found responses for detail routes", async () => {
    await expectResponseContract(
      "/models/{id}",
      await getModel(
        new Request("https://example.test/api/models/missing-contract-model"),
        { params: Promise.resolve({ id: "missing-contract-model" }) },
      ),
      404,
    );
    await expectResponseContract(
      "/providers/{id}/free-models",
      await getProviderFreeModels(
        new Request("https://example.test/api/providers/missing-contract-provider/free-models"),
        { params: Promise.resolve({ id: "missing-contract-provider" }) },
      ),
      404,
    );
    await expectResponseContract(
      "/harnesses/{id}/free-models",
      await getHarnessFreeModels(
        new Request("https://example.test/api/harnesses/missing-contract-harness/free-models"),
        { params: Promise.resolve({ id: "missing-contract-harness" }) },
      ),
      404,
    );
  });
});
