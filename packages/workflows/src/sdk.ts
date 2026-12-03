import type { EmittableEvent, EventType } from "./events.ts";
import type { JsonObject, JsonValue } from "./json.ts";

/**
 * The step SDK (spec 4.2): `comp`, the object every code step gets. The TypeScript types here are
 * for the engine and the API. `SDK_TYPES` is the same surface as declaration text, which the
 * `workflows` agent writes beside step code to typecheck it (`check_step`). The tools come from
 * the gateway's schemas, so `sdkTypes(tools)` adds one typed method per tool.
 *
 * Step code annotates its argument with the global `Step` type:
 *
 *   export default async function ({ inputs, comp }: Step) { ... }
 *
 * The runner strips the types, so the annotation costs nothing at run time.
 */

/** The part of JSON Schema that gateway tool inputs use. */
export interface JsonSchema {
  readonly type?: string | readonly string[];
  readonly properties?: Readonly<Record<string, JsonSchema>>;
  readonly required?: readonly string[];
  readonly items?: JsonSchema | readonly JsonSchema[];
  readonly prefixItems?: readonly JsonSchema[];
  readonly enum?: readonly (string | number | boolean | null)[];
  readonly const?: string | number | boolean | null;
  readonly anyOf?: readonly JsonSchema[];
  readonly oneOf?: readonly JsonSchema[];
  readonly allOf?: readonly JsonSchema[];
  readonly additionalProperties?: boolean | JsonSchema;
  readonly description?: string;
  readonly $ref?: string;
  readonly $defs?: Readonly<Record<string, JsonSchema>>;
  readonly definitions?: Readonly<Record<string, JsonSchema>>;
}

/** A gateway tool as the SDK generator needs it. */
export interface SdkTool {
  /** Without the `comp__` prefix, such as `get_company`. */
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly readOnly: boolean;
}

/** `inputs.event` in a run that an event started. */
export interface StepEvent {
  readonly type: EventType;
  readonly subjectId: string;
  readonly actorUserId: string | null;
  readonly occurredAt: string;
}

export interface WaitOptions {
  /** A duration such as `30m`, `2h` or `3d`, or milliseconds. */
  readonly for?: string | number;
  /** An ISO time or a Date. With `for` too, the step resumes at the later of the two. */
  readonly until?: string | Date;
  /** JSON that the next run of the step reads as `inputs.$resume`. */
  readonly state?: JsonValue;
}

export interface RetryOptions {
  /** Tries in all, 1 to 10. Default 3. */
  readonly attempts?: number;
  /** Milliseconds before the second try; each wait after it doubles. Default 1000. */
  readonly backoff?: number;
}

/** A function a tool or app call becomes. Tools have no output schema, so the result is JSON. */
export type ToolCall = (input?: JsonObject) => Promise<JsonValue>;

/** The `comp` object, as the runner builds it. */
export interface Comp {
  readonly tools: Readonly<Record<string, ToolCall>>;
  apps(connectionId: string): Readonly<Record<string, ToolCall>>;
  retry<T>(fn: () => Promise<T> | T, options?: RetryOptions): Promise<T>;
  wait(options: WaitOptions): CompControl;
  skip(reason?: string): CompControl;
  emit(type: EmittableEvent, subjectId: string): void;
  log(...args: readonly (JsonValue | undefined)[]): void;
}

/** What `comp.wait` and `comp.skip` return; the step returns it to the engine. */
export interface CompControl {
  readonly __compControl: "wait" | "skip";
}

/** The members of `comp`, with what each does, for the agent's instructions and the docs. */
export const SDK_MEMBERS = [
  {
    member: "comp.tools.<name>(input)",
    does: "Calls the comp__<name> gateway tool. Needs a comp grant for the tool.",
  },
  {
    member: "comp.apps(connectionId).<tool>(input)",
    does: "Calls a connected app's tool. Needs an app grant with read or write access.",
  },
  {
    member: "comp.retry(fn, { attempts, backoff })",
    does: "Retries a block inside the step's time limit. Never retries outcome_unknown or not_granted.",
  },
  {
    member: "return comp.wait({ for, until, state })",
    does: "Ends the step; the engine runs it again later, with state in inputs.$resume. At most 30 days.",
  },
  {
    member: "return comp.skip(reason)",
    does: "Ends the run early as succeeded. Later steps do not run.",
  },
  {
    member: "comp.emit(type, subjectId)",
    does: "Records an event (company.researched, contact.researched, deal.researched, field.filled) when the step succeeds.",
  },
  {
    member: "comp.log(...) / console.log(...)",
    does: "Writes to the step's log; the first 8 KB is kept.",
  },
] as const;

/** The SDK's fixed declarations. `CompTools` is empty here; `sdkTypes` adds the tools to it. */
export const SDK_TYPES = `/** Every workflow event type. */
type CompEventType =
  | "company.created"
  | "contact.created"
  | "deal.created"
  | "deal.stage_changed"
  | "company.researched"
  | "contact.researched"
  | "deal.researched"
  | "member.joined"
  | "field.filled";

/** The events a step may emit with comp.emit. */
type CompEmittableEvent = "company.researched" | "contact.researched" | "deal.researched" | "field.filled";

/** What a tool answers. Read its shape with try_tool or from a run's output; never guess it. */
type CompToolOutput = any;

/** One tool call. */
type CompToolCall = (input?: object) => Promise<CompToolOutput>;

/** The comp__* gateway tools, by name without the comp__ prefix. Only granted tools may be called. */
interface CompTools {}

/** inputs.event, in a run that an event started. IDs only: read details with comp.tools. */
interface CompStepEvent {
  type: CompEventType;
  subjectId: string;
  actorUserId: string | null;
  occurredAt: string;
}

/** A step's inputs: its ports by name, plus what the engine sets. */
interface CompStepInputs {
  /** What started the run, when an event did. */
  event?: CompStepEvent;
  /** The manual run's input, when someone pressed Run. */
  manual?: Record<string, any>;
  /** When a schedule started the run. */
  schedule?: { scheduledAt: string };
  /** The state from this step's last comp.wait, when it resumes. */
  $resume?: any;
  /** An each step's batch. */
  items?: any[];
  /** An each step's batch number, from 0. */
  item_index?: number;
  [port: string]: any;
}

interface CompWaitOptions {
  /** A duration such as "30m", "2h" or "3d", or milliseconds. */
  for?: string | number;
  /** An ISO time or a Date. With for too, the step resumes at the later of the two. */
  until?: string | Date;
  /** JSON that the next run of the step reads as inputs.$resume. */
  state?: unknown;
}

interface CompRetryOptions {
  /** Tries in all, 1 to 10. Default 3. */
  attempts?: number;
  /** Milliseconds before the second try; each wait after it doubles. Default 1000. */
  backoff?: number;
}

/** Return it from the step: comp.wait or comp.skip. */
interface CompControl {
  readonly __compControl: "wait" | "skip";
}

/** A failed SDK call. code is fixed, such as not_granted, unavailable or outcome_unknown. */
declare class CompError extends Error {
  readonly code: string;
}

interface Comp {
  /** The comp__* gateway tools this step has grants for. */
  readonly tools: CompTools & Record<string, CompToolCall>;
  /** A connected app's tools. Needs a grant for the connection. */
  apps(connectionId: string): Record<string, CompToolCall>;
  /** Retries fn. Never retries outcome_unknown or not_granted. */
  retry<T>(fn: () => Promise<T> | T, options?: CompRetryOptions): Promise<T>;
  /** Return it to end the step and run it again later. At most 30 days. */
  wait(options: CompWaitOptions): CompControl;
  /** Return it to end the run early as succeeded. Later steps do not run. */
  skip(reason?: string): CompControl;
  /** Records an event when the step succeeds. */
  emit(type: CompEmittableEvent, subjectId: string): void;
  /** Writes to the step's log. The first 8 KB is kept. */
  log(...args: unknown[]): void;
  readonly CompError: typeof CompError;
}

/** The argument of a step's default export. */
interface Step<Inputs extends CompStepInputs = CompStepInputs> {
  inputs: Inputs;
  comp: Comp;
}
`;

function isSchemaList(
  items: JsonSchema | readonly JsonSchema[] | undefined,
): items is readonly JsonSchema[] {
  return Array.isArray(items);
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

const keyText = (name: string) => (IDENTIFIER.test(name) ? name : JSON.stringify(name));

function docComment(
  text: string | undefined,
  indent: string,
  extra: readonly string[] = [],
): string {
  const lines = [...(text ? text.split("\n") : []), ...extra].flatMap((line) => {
    const clean = line.replaceAll("*/", "*\\/").trimEnd();

    return clean === "" ? [] : [clean];
  });

  if (lines.length === 0) return "";

  if (lines.length === 1) return `${indent}/** ${lines[0]} */\n`;

  return `${indent}/**\n${lines.map((line) => `${indent} * ${line}`).join("\n")}\n${indent} */\n`;
}

function resolveRef(ref: string, root: JsonSchema): JsonSchema | null {
  const match = /^#\/(\$defs|definitions)\/(.+)$/.exec(ref);

  if (!match) return null;

  const table = match[1] === "$defs" ? root.$defs : root.definitions;

  const name = decodeURIComponent(match[2] ?? "")
    .replaceAll("~1", "/")
    .replaceAll("~0", "~");

  return table ? (Object.entries(table).find(([key]) => key === name)?.[1] ?? null) : null;
}

const literal = (value: string | number | boolean | null) => JSON.stringify(value);

const union = (parts: readonly string[]) => {
  const unique = [...new Set(parts)];

  return unique.length === 0
    ? "never"
    : unique.length === 1
      ? (unique[0] ?? "never")
      : unique.map((part) => (part.includes("=>") ? `(${part})` : part)).join(" | ");
};

/**
 * The TypeScript type of a JSON Schema. Unknown keywords give `unknown`, so a schema the generator
 * does not understand still typechecks loosely instead of wrongly.
 */
export function schemaToType(
  schema: JsonSchema | boolean,
  root: JsonSchema,
  indent = "",
  depth = 0,
): string {
  if (schema === true) return "unknown";

  if (schema === false) return "never";

  if (depth > 12) return "unknown";

  const next = (inner: JsonSchema | boolean, innerIndent = indent) =>
    schemaToType(inner, root, innerIndent, depth + 1);

  if (schema.$ref !== undefined) {
    const target = resolveRef(schema.$ref, root);

    return target ? next(target) : "unknown";
  }

  if (schema.const !== undefined) return literal(schema.const);

  if (schema.enum !== undefined) return union(schema.enum.map(literal));

  if (schema.anyOf !== undefined || schema.oneOf !== undefined)
    return union([...(schema.anyOf ?? []), ...(schema.oneOf ?? [])].map((member) => next(member)));

  if (schema.allOf !== undefined)
    return schema.allOf.length === 0
      ? "unknown"
      : schema.allOf.map((member) => `(${next(member)})`).join(" & ");

  const types: readonly string[] =
    schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type];

  if (types.length > 1) return union(types.map((type) => next({ ...schema, type })));

  switch (types[0]) {
    case "string":
      return "string";
    case "number":
    case "integer":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "array": {
      if (schema.prefixItems !== undefined)
        return `[${schema.prefixItems.map((item) => next(item)).join(", ")}]`;

      const items = schema.items;

      if (isSchemaList(items)) return `[${items.map((item) => next(item)).join(", ")}]`;

      const item = items === undefined ? "unknown" : next(items);

      return /^[A-Za-z0-9_."]+$/.test(item) ? `${item}[]` : `Array<${item}>`;
    }

    case "object":
      return objectType(schema, root, indent, depth);
    case undefined:
      return schema.properties !== undefined ? objectType(schema, root, indent, depth) : "unknown";
    default:
      return "unknown";
  }
}

function objectType(schema: JsonSchema, root: JsonSchema, indent: string, depth: number): string {
  const inner = `${indent}  `;
  const required = new Set(schema.required ?? []);
  const properties = Object.entries(schema.properties ?? {});
  const rest = schema.additionalProperties;

  const lines = properties.map(
    ([name, property]) =>
      `${docComment(property.description, inner)}${inner}${keyText(name)}${required.has(name) ? "" : "?"}: ${schemaToType(property, root, inner, depth + 1)};\n`,
  );

  // `additionalProperties: true` beside named properties is Schema's lenient default; leaving it
  // out keeps excess-property checks, which catch a misspelt field in step code.
  const open = rest === true ? properties.length === 0 : rest !== undefined && rest !== false;

  if (open && rest !== undefined && rest !== false)
    lines.push(
      `${inner}[key: string]: ${rest === true ? "unknown" : schemaToType(rest, root, inner, depth + 1)};\n`,
    );

  if (lines.length === 0) return "{}";

  return `{\n${lines.join("")}${indent}}`;
}

/** True when the input has no required fields, so the call may leave it out. */
function inputOptional(schema: JsonSchema, root: JsonSchema): boolean {
  const target = schema.$ref ? resolveRef(schema.$ref, root) : schema;

  return (target?.required ?? []).length === 0;
}

/**
 * The step SDK's declarations with one method per gateway tool: the fixed `SDK_TYPES` plus
 * `interface CompTools { … }`, which merges with its empty declaration. Each method carries the
 * tool's description and whether it reads or writes.
 */
export function sdkTypes(tools: readonly SdkTool[]): string {
  const methods = tools
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map((tool) => {
      const kind = tool.readOnly
        ? "Reads only."
        : "Writes. In a preview it returns a stub and is recorded as would-do.";

      const input = schemaToType(tool.inputSchema, tool.inputSchema, "  ");
      const optional = inputOptional(tool.inputSchema, tool.inputSchema) ? "?" : "";

      return `${docComment(tool.description, "  ", [kind])}  ${keyText(tool.name)}(input${optional}: ${input}): Promise<CompToolOutput>;\n`;
    });

  return `// Generated from the gateway tool schemas by sdkTypes(). Do not edit.

${SDK_TYPES}
interface CompTools {
${methods.join("")}}
`;
}
