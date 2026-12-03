import { Schema } from "effect";
import type { AgentReturn } from "./definition.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "./json.ts";

/**
 * Agent steps (spec 4.3): the task the `comp` agent gets, the output schema built from `returns`,
 * the check of the typed result at settle, and the session's create-once key.
 */

/** One value the task refers to, by the path the task uses (`field.label`). */
export interface TaskInput {
  readonly name: string;
  readonly value: JsonValue;
}

export interface AgentTask {
  /** The task with each reference as a marker, `[input: name]` or `[items]`. */
  readonly task: string;
  /** The values the markers name, once each, in the order the task first names them. */
  readonly inputs: readonly TaskInput[];
  /** The batch of an `each` item, when the task names `{{items}}`. */
  readonly items: readonly JsonValue[] | null;
}

function valueAt(inputs: JsonObject, path: readonly string[]): JsonValue | undefined {
  let current: JsonValue | undefined = inputs;

  for (const key of path) {
    if (!isJsonObject(current)) return undefined;

    current = current[key];
  }

  return current;
}

/**
 * Splits an agent step's task from its input values, as comp-neo's browser task does. Every
 * `{{inputs.<path>}}` the inputs hold becomes `[input: <path>]` and `{{items}}` becomes `[items]`,
 * so no value lands in the instruction text: the values go beside it as data. A reference the
 * inputs do not hold stays as written, so the agent sees it rather than a guess.
 */
export function renderAgentTask(
  task: string,
  inputs: JsonObject,
  items: readonly JsonValue[] | null = null,
): AgentTask {
  const referenced = new Map<string, JsonValue>();
  let namesItems = false;

  const rendered = task
    .replaceAll(
      /\{\{\s*inputs\.([A-Za-z0-9_$]+(?:\.[A-Za-z0-9_]+)*)\s*\}\}/g,
      (reference, path: string) => {
        const value = valueAt(inputs, path.split("."));

        if (value === undefined) return reference;

        referenced.set(path, value);

        return `[input: ${path}]`;
      },
    )
    .replaceAll(/\{\{\s*items\s*\}\}/g, (reference) => {
      if (items === null) return reference;

      namesItems = true;

      return "[items]";
    });

  return {
    task: rendered,
    inputs: [...referenced].map(([name, value]) => ({ name, value })),
    items: namesItems ? items : null,
  };
}

/** The JSON Schema for the session's `outputSchema`: one required field per return. */
export function agentOutputSchema(returns: readonly AgentReturn[]): JsonObject {
  const properties: Record<string, JsonObject> = {};

  for (const field of returns)
    properties[field.name] =
      field.type === "date"
        ? { type: "string", format: "date", description: field.description }
        : field.type === "list"
          ? { type: "array", items: { type: "string" }, description: field.description }
          : { type: field.type, description: field.description };

  return {
    type: "object",
    properties,
    required: returns.map((field) => field.name),
    additionalProperties: false,
  };
}

export type AgentResultCheck =
  | { readonly ok: true; readonly output: JsonObject }
  | { readonly ok: false; readonly error: string };

const DateText = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}/),
  Schema.makeFilter((text: string) => !Number.isNaN(Date.parse(text))),
);

/** The check for each return type. */
const RETURN_TYPES = {
  string: Schema.is(Schema.String),
  number: Schema.is(Schema.Finite),
  boolean: Schema.is(Schema.Boolean),
  date: Schema.is(DateText),
  list: Schema.is(Schema.Array(Schema.String)),
} as const;

/**
 * Checks the session's typed result against the step's `returns` at settle. The output keeps only
 * the declared fields. A missing or wrongly typed field fails the step with a sentence that names
 * the field.
 */
export function checkAgentResult(
  returns: readonly AgentReturn[],
  result: JsonValue | undefined,
): AgentResultCheck {
  if (!isJsonObject(result)) return { ok: false, error: "The agent returned no result." };

  const output: Record<string, JsonValue> = {};

  for (const field of returns) {
    const value = result[field.name];

    if (!RETURN_TYPES[field.type](value))
      return {
        ok: false,
        error: `The agent's result has no ${field.type} "${field.name}".`,
      };

    output[field.name] = value ?? null;
  }

  return { ok: true, output };
}

/**
 * eve's create-once key for an agent step's session: `wf:<runId>:<nodeKey>:<attempt>`, with the
 * item index before the attempt for an `each` item.
 */
export function agentOperationId(
  runId: string,
  nodeKey: string,
  attempt: number,
  itemIndex: number | null = null,
): string {
  return itemIndex === null
    ? `wf:${runId}:${nodeKey}:${attempt}`
    : `wf:${runId}:${nodeKey}:${itemIndex}:${attempt}`;
}
