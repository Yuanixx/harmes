/**
 * Minimal Standard Schema v1 + Standard JSON Schema V1 implementation (https://standardschema.dev).
 *
 * OpenCode's plugin borders accept `StandardSchemaV1` wherever a schema is expected:
 *   - `Tool.ValueSchema`      = Schema.Codec | StandardSchemaV1 | JsonSchema
 *   - RPC `PortableMethod`    = StandardSchemaV1 | JsonSchema
 * Tool registration additionally converts the schema to JSON Schema (draft 2020-12) through
 * `~standard.jsonSchema`, so every schema here also carries that conversion.
 * Only plain JSON values cross these borders, which is all Harmes needs.
 */

export interface StandardIssue {
  readonly message: string
  readonly path?: ReadonlyArray<PropertyKey>
}

export type StandardResult<T> = { readonly value: T } | { readonly issues: ReadonlyArray<StandardIssue> }

export type JsonObject = Record<string, unknown>

export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": {
    readonly version: 1
    readonly vendor: string
    readonly validate: (value: unknown) => StandardResult<Output>
    readonly jsonSchema: {
      readonly input: (options: { readonly target: "draft-2020-12" }) => JsonObject
      readonly output: (options: { readonly target: "draft-2020-12" }) => JsonObject
    }
    readonly types?: { readonly input: Input; readonly output: Output }
  }
}

export interface Schema<T = unknown> extends StandardSchemaV1<unknown, T> {
  readonly parse: (value: unknown, path: PropertyKey[], issues: StandardIssue[]) => T
}

export interface OptionalSchema<T> {
  readonly optional: true
  readonly schema: Schema<T>
}

type Shape = Record<string, Schema<any> | OptionalSchema<any>>
type InferField<F> = F extends OptionalSchema<infer T> ? T | undefined : F extends Schema<infer T> ? T : never
export type InferObject<S extends Shape> = { [K in keyof S]: InferField<S[K]> }

function cloneJson<T extends JsonObject>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function make<T>(parse: Schema<T>["parse"], json: JsonObject): Schema<T> {
  return {
    parse,
    "~standard": {
      version: 1,
      vendor: "harmes",
      validate(value: unknown): StandardResult<T> {
        const issues: StandardIssue[] = []
        const parsed = parse(value, [], issues)
        return issues.length > 0 ? { issues } : { value: parsed }
      },
      jsonSchema: {
        input: () => cloneJson(json),
        output: () => cloneJson(json),
      },
    },
  }
}

/** JSON Schema (draft 2020-12) of a schema, for nesting inside array/object/union. */
function jsonOf(schema: Schema<any>): JsonObject {
  return schema["~standard"].jsonSchema.input({ target: "draft-2020-12" })
}

function fail<T>(issues: StandardIssue[], path: PropertyKey[], message: string, fallback: T): T {
  issues.push({ message, path })
  return fallback
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export const S = {
  any(): Schema<unknown> {
    return make((value) => value, {})
  },
  string(): Schema<string> {
    return make(
      (value, path, issues) => (typeof value === "string" ? value : fail(issues, path, "expected string", "")),
      { type: "string" },
    )
  },
  nonEmptyString(): Schema<string> {
    return make(
      (value, path, issues) => {
        if (typeof value !== "string") return fail(issues, path, "expected string", "")
        if (value.trim().length === 0) return fail(issues, path, "must not be empty", "")
        return value
      },
      { type: "string", minLength: 1 },
    )
  },
  number(): Schema<number> {
    return make(
      (value, path, issues) =>
        typeof value === "number" && Number.isFinite(value) ? value : fail(issues, path, "expected number", 0),
      { type: "number" },
    )
  },
  positiveInt(): Schema<number> {
    return make(
      (value, path, issues) => {
        if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
          return fail(issues, path, "expected positive integer", 1)
        }
        return value
      },
      { type: "integer", minimum: 1 },
    )
  },
  boolean(): Schema<boolean> {
    return make(
      (value, path, issues) =>
        typeof value === "boolean" ? value : fail(issues, path, "expected boolean", false),
      { type: "boolean" },
    )
  },
  literal<T extends string | number | boolean>(...values: T[]): Schema<T> {
    return make(
      (value, path, issues) =>
        values.includes(value as T) ? (value as T) : fail(issues, path, `expected one of: ${values.join(", ")}`, values[0]),
      { enum: [...values] },
    )
  },
  array<T>(item: Schema<T>): Schema<T[]> {
    return make(
      (value, path, issues) => {
        if (!Array.isArray(value)) return fail(issues, path, "expected array", [])
        return value.map((entry, index) => item.parse(entry, [...path, index], issues))
      },
      { type: "array", items: jsonOf(item) },
    )
  },
  record<T>(valueSchema: Schema<T>): Schema<Record<string, T>> {
    return make(
      (value, path, issues) => {
        if (!isRecord(value)) return fail(issues, path, "expected object", {})
        const out: Record<string, T> = {}
        for (const [key, entry] of Object.entries(value)) {
          out[key] = valueSchema.parse(entry, [...path, key], issues)
        }
        return out
      },
      { type: "object", additionalProperties: jsonOf(valueSchema) },
    )
  },
  object<S extends Shape>(shape: S, options: { strict?: boolean } = {}): Schema<InferObject<S>> {
    const properties: Record<string, JsonObject> = {}
    const required: string[] = []
    for (const [key, field] of Object.entries(shape)) {
      const optional = "optional" in field && field.optional === true
      const schema: Schema<any> = optional ? (field as OptionalSchema<any>).schema : (field as Schema<any>)
      properties[key] = jsonOf(schema)
      if (!optional) required.push(key)
    }
    const json: JsonObject = { type: "object", properties, required }
    if (options.strict) json.additionalProperties = false
    return make((value, path, issues) => {
      if (!isRecord(value)) return fail(issues, path, "expected object", {} as InferObject<S>)
      const out: Record<string, unknown> = {}
      for (const [key, field] of Object.entries(shape)) {
        const optional = "optional" in field && field.optional === true
        const schema: Schema<any> = optional ? (field as OptionalSchema<any>).schema : (field as Schema<any>)
        if (!(key in value) || value[key] === undefined) {
          if (!optional) issues.push({ message: `missing required field: ${key}`, path: [...path, key] })
          continue
        }
        out[key] = schema.parse(value[key], [...path, key], issues)
      }
      if (options.strict) {
        for (const key of Object.keys(value)) {
          if (!(key in shape)) issues.push({ message: `unknown field: ${key}`, path: [...path, key] })
        }
      }
      return out as InferObject<S>
    }, json)
  },
  union<T>(...schemas: Schema<T>[]): Schema<T> {
    return make(
      (value, path, issues) => {
        for (const schema of schemas) {
          const trial: StandardIssue[] = []
          const parsed = schema.parse(value, path, trial)
          if (trial.length === 0) return parsed
        }
        return fail(issues, path, "value does not match any allowed shape", schemas[0].parse(undefined, path, []))
      },
      { anyOf: schemas.map(jsonOf) },
    )
  },
}

export function optional<T>(schema: Schema<T>): OptionalSchema<T> {
  return { optional: true, schema }
}

export function issuesToText(issues: ReadonlyArray<StandardIssue>): string {
  return issues
    .map((issue) => (issue.path && issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message))
    .join("; ")
}

export function array<T>(item: Schema<T>): Schema<T[]> {
  return S.array(item)
}

export function object<Sh extends Shape>(shape: Sh, options: { strict?: boolean } = {}): Schema<InferObject<Sh>> {
  return S.object(shape, options)
}
