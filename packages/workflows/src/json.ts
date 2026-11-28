/** JSON as it is stored in Postgres `jsonb` and passed between steps. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export type JsonObject = { readonly [key: string]: JsonValue };

/** True for a JSON object (not an array, not null). */
export function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- the value is already JSON; this picks the object case of its union.
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
