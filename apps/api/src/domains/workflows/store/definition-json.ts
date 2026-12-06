import type { WorkflowDefinition } from "@comp/workflows/definition";
import type { JsonValue } from "@comp/workflows/json";

/**
 * A definition as the JSON a `jsonb` column stores. A decoded definition is plain JSON already,
 * so the round trip only drops optional keys that are absent.
 */
export function definitionJson(definition: WorkflowDefinition): JsonValue {
  const json: JsonValue = JSON.parse(JSON.stringify(definition));

  return json;
}
