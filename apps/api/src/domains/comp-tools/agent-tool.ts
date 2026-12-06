import type { LocalTool } from "@comp/integrations/gateway";
import { Effect, Option, Schema } from "effect";
import { dieOnStoreError, type StoreError } from "../../platform/failures.ts";
import type { Runner } from "../../platform/runtime.ts";

/**
 * The agent's tools as Effects (ADR 0062). A tool's call is an Effect; the MCP gateway takes
 * Promise tools (`LocalTool`), so the layer that owns the tools converts them once, at that
 * boundary, with its runner (`toLocalTools`).
 */

/** The tool's answer: JSON the model reads. A type alias: MCP results need an index signature. */
export type ToolResult = {
  isError?: boolean;
  content: [{ type: "text"; text: string }];
};

/** The arguments the gateway passes to a tool. */
export type ToolArguments = Parameters<LocalTool["call"]>[0];

/** What a tool call answers, as the gateway reads it. */
export type ToolAnswer = Awaited<ReturnType<LocalTool["call"]>>;

/** One tool: its MCP definition, and a call that answers as an Effect. */
export interface AgentTool<E = never> {
  readonly tool: LocalTool["tool"];
  readonly call: (args: ToolArguments) => Effect.Effect<ToolAnswer, E>;
}

export const answer = <T>(value: T): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
});

export const refuse = (message: string): ToolResult => ({
  isError: true,
  content: [{ type: "text", text: message }],
});

const UNAVAILABLE = "Comp AI could not do that. Try again later.";

/**
 * A service call as the tool's answer: its value as JSON, its first failure's message as a
 * refusal the model reads. A defect is logged and refused with a generic message.
 */
export const run = <A, E extends { readonly message: string }, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<ToolResult, never, R> =>
  effect.pipe(
    Effect.map(answer),
    Effect.catch((error) => Effect.succeed(refuse(error.message))),
    Effect.catchDefect((defect) =>
      Effect.logError("tool: call failed", defect).pipe(Effect.as(refuse(UNAVAILABLE))),
    ),
  );

/** The tool as the gateway calls it: each call runs through `runner`. */
export const toLocalTool =
  (runner: Runner) =>
  <E>(entry: AgentTool<E>): LocalTool => ({
    tool: entry.tool,
    call: (args) => runner.run(entry.call(args)),
  });

export const toLocalTools = <E>(
  runner: Runner,
  tools: readonly AgentTool<E>[],
): readonly LocalTool[] => tools.map(toLocalTool(runner));

/** The top-level parameters of a tool's input JSON Schema, and which are required. */
const InputParams = Schema.Struct({
  properties: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  required: Schema.optional(Schema.Array(Schema.String)),
});

const decodeInputParams = Schema.decodeUnknownOption(InputParams);

const NO_PARAMS: typeof InputParams.Type = {};

/** One `comp__` tool: its MCP definition, and a call that decodes its arguments first. */
export function tool<S extends Schema.Top & { readonly DecodingServices: never }>(
  definition: {
    readonly name: string;
    readonly description: string;
    readonly readOnly: boolean;
    readonly destructive?: boolean;
    /** The tool reaches people outside the CRM, such as a sent email; such a change is risky. */
    readonly openWorld?: boolean;
    readonly input: S;
  },
  call: (input: S["Type"]) => Effect.Effect<ToolResult, StoreError>,
): AgentTool {
  const decode = Schema.decodeUnknownOption(definition.input);
  const document = Schema.toJsonSchemaDocument(definition.input);
  const params = Option.getOrElse(decodeInputParams(document.schema), () => NO_PARAMS);
  const names = Object.keys(params.properties ?? {});
  const required = new Set(params.required ?? []);

  const takes = `comp__${definition.name} takes ${
    names.map((name) => (required.has(name) ? name : `${name}?`)).join(", ") || "no input"
  }.`;

  /**
   * The model often calls a deferred tool without reading its schema, guessing names such as
   * `contactId` for `contact_id`; a struct drops unknown keys, so the call fails for a missing
   * one. Name the keys it got wrong and the ones the tool takes, so the next call is right.
   */
  const hint = (args: ToolArguments) => {
    const unknown = Object.keys(args).filter((key) => !names.includes(key));

    return unknown.length > 0 ? `Unknown parameters: ${unknown.join(", ")}. ${takes}` : takes;
  };

  const hints = {
    readOnlyHint: definition.readOnly,
    destructiveHint: definition.destructive ?? false,
  };

  const annotations =
    definition.openWorld === undefined ? hints : { ...hints, openWorldHint: definition.openWorld };

  return {
    tool: {
      name: `comp__${definition.name}`,
      description: definition.description,
      // SAFETY: a Struct schema's JSON Schema document is an object schema.
      inputSchema: { ...document.schema, type: "object" } as LocalTool["tool"]["inputSchema"],
      annotations,
    },
    call: Effect.fn(`comp__${definition.name}`)(function* (args: ToolArguments) {
      const input = decode(args);

      if (Option.isNone(input)) {
        return refuse(`Invalid input for comp__${definition.name}. ${hint(args)}`);
      }

      const result = yield* call(input.value);
      const [content] = result.content;
      const misnamed = hint(args);

      // A refusal after unknown keys most likely comes from them (a missing `domain`).
      return result.isError && misnamed !== takes ? refuse(`${content.text} ${misnamed}`) : result;
    }, dieOnStoreError),
  };
}
