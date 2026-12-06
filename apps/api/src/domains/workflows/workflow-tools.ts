import { isJsonObject, type JsonObject, type JsonValue } from "@comp/workflows/json";
import { type JsonSchema, sdkTypes } from "@comp/workflows/sdk";
import { Cause, Effect, Exit } from "effect";
import type { AgentTool, ToolAnswer } from "../comp-tools/agent-tool.ts";

/**
 * The tools a workflow step can be granted, as the `workflows` agent sees them (spec 6:
 * `list_tools`, `try_tool`, `check_step`): the CRM's own `comp__*` tools and the tools of the
 * member's connected apps. `try_tool` runs only read-only tools, as the member; a write answers
 * `approval_required`, so the agent never changes data while it writes code.
 */

/** Who asks: the member and the workspace their token names. */
export interface ToolCaller {
  readonly userId: string;
  readonly workspaceId: string;
}

/** A workspace connection's tool (spec 9.1.4). */
export interface AppTool {
  /** The connection's `cnx_` id; a step's app grant names it as `connectionId`. */
  readonly connectionId: string;
  /** The connection's key (its tool prefix), shown to the agent; the id when absent. */
  readonly app?: string;
  /** The tool's own name, without the `<key>__` prefix. */
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonObject;
  readonly readOnly: boolean;
}

export interface WorkflowToolsDeps {
  /** The CRM's tools for the caller (`CompTools.toolsFor`). */
  readonly comp: (caller: ToolCaller) => readonly AgentTool[];
  readonly apps: {
    readonly list: (caller: ToolCaller) => Effect.Effect<readonly AppTool[]>;
    readonly call: (
      caller: ToolCaller,
      connectionId: string,
      tool: string,
      input: JsonObject,
    ) => Effect.Effect<{ readonly isError: boolean; readonly text: string }>;
  };
}

/** One tool in the agent's `list_tools`. */
export interface ListedTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonValue;
  readonly readOnly: boolean;
  readonly kind: "comp" | "app";
  readonly connectionId?: string;
  readonly app?: string;
}

export type TryResult =
  | { readonly ok: true; readonly output: JsonValue }
  | {
      readonly ok: false;
      readonly code: "approval_required" | "unknown_tool" | "tool_error";
      readonly message: string;
    };

/**
 * CRM tools that nothing inside a workflow may use (the tools `CompTools` hides for origin
 * `workflow`): starting another workflow from a step is not a step's job. The editor never lists
 * them, the engine never grants them and the step gateway never serves them.
 */
const NOT_FOR_STEPS: ReadonlySet<string> = new Set(["start_workflow"]);

const bare = (name: string) => name.replace(/^comp__/, "");

/**
 * Read-only CRM tools that send what the caller passes to a third party: a web page fetch and the
 * paid lookups. Step code could put CRM or mailbox data in a URL or a query, past the sandbox's
 * network policy, so a preview answers them as "would do" and `try_tool` does not run them.
 */
const SENDS_OUT: ReadonlySet<string> = new Set([
  "read_web_page",
  "lookup_company",
  "find_people",
  "find_email",
  "verify_email",
  "find_phone",
  "enrich_person",
  "linkedin_profile",
  "find_photo",
  "enrich_company",
  "find_companies",
  "similar_companies",
]);

/** Whether a CRM tool (with or without its `comp__` prefix) sends its input off the CRM. */
export const sendsOut = (tool: string) => SENDS_OUT.has(bare(tool));

/** Whether a CRM tool (with or without its `comp__` prefix) is closed to workflows. */
export const hiddenFromWorkflows = (tool: string) => NOT_FOR_STEPS.has(bare(tool));

/** A step's grants without the CRM tools that are closed to workflows. */
export function stepGrants<G extends { readonly kind: string; readonly tool?: string }>(
  grants: readonly G[],
): G[] {
  return grants.filter(
    (grant) =>
      grant.kind !== "comp" || grant.tool === undefined || !hiddenFromWorkflows(grant.tool),
  );
}

const jsonOf = (value: AgentTool["tool"]["inputSchema"]): JsonValue => {
  const json: JsonValue = JSON.parse(JSON.stringify(value));

  return json;
};

/** A tool's text answer as JSON when it is JSON, else the text itself. */
export function outputOf(text: string): JsonValue {
  try {
    const parsed: JsonValue = JSON.parse(text);

    return parsed;
  } catch {
    return text;
  }
}

const textOf = (result: ToolAnswer) =>
  result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");

/** Why a tool call threw, as one line for the agent. */
const thrownMessage = (tool: string, cause: unknown) =>
  `${tool} failed: ${cause instanceof Error ? cause.message : String(cause)}`.slice(0, 500);

export function makeWorkflowTools(deps: WorkflowToolsDeps) {
  const compTools = (caller: ToolCaller) =>
    deps.comp(caller).filter((entry) => !hiddenFromWorkflows(entry.tool.name));

  /** The member's app tools; none when the gateway fails, so the CRM tools still list. */
  const appTools = (caller: ToolCaller) =>
    deps.apps.list(caller).pipe(Effect.catchDefect(() => Effect.succeed<readonly AppTool[]>([])));

  return {
    list: Effect.fn("WorkflowTools.list")(function* (caller: ToolCaller) {
      const comp: ListedTool[] = compTools(caller).map((entry) => ({
        name: bare(entry.tool.name),
        description: entry.tool.description ?? "",
        inputSchema: jsonOf(entry.tool.inputSchema),
        readOnly: entry.tool.annotations?.readOnlyHint === true,
        kind: "comp",
      }));

      const apps: ListedTool[] = (yield* appTools(caller)).map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        readOnly: tool.readOnly,
        kind: "app",
        connectionId: tool.connectionId,
        app: tool.app ?? tool.connectionId,
      }));

      return [...comp, ...apps];
    }),

    /** Step code's `comp` declarations over the CRM tools (`check_step` typechecks against them). */
    sdkTypes: (caller: ToolCaller) =>
      sdkTypes(
        compTools(caller).map((entry) => {
          const schema: JsonSchema = JSON.parse(JSON.stringify(entry.tool.inputSchema));

          return {
            name: bare(entry.tool.name),
            description: entry.tool.description ?? "",
            inputSchema: schema,
            readOnly: entry.tool.annotations?.readOnlyHint === true,
          };
        }),
      ),

    tryTool: Effect.fn("WorkflowTools.tryTool")(function* (
      caller: ToolCaller,
      request: {
        readonly tool: string;
        readonly connectionId?: string | undefined;
        readonly input: JsonValue;
      },
    ): Effect.fn.Return<TryResult> {
      const input = isJsonObject(request.input) ? request.input : {};

      if (request.connectionId === undefined) {
        const entry = compTools(caller).find(
          (candidate) => bare(candidate.tool.name) === bare(request.tool),
        );

        if (!entry)
          return {
            ok: false,
            code: "unknown_tool",
            message: `There is no Comp AI tool ${request.tool}.`,
          };

        if (entry.tool.annotations?.readOnlyHint !== true)
          return {
            ok: false,
            code: "approval_required",
            message: `${bare(request.tool)} changes data, so it is not tried. Use it in a step and run a preview: writes are recorded as "would do".`,
          };

        if (sendsOut(request.tool))
          return {
            ok: false,
            code: "approval_required",
            message: `${bare(request.tool)} sends its input outside Comp AI, so it is not tried. Use it in a step: a preview records it as "would do", and published runs call it.`,
          };

        const called = yield* Effect.exit(entry.call(input));

        if (Exit.isFailure(called))
          return {
            ok: false,
            code: "tool_error",
            message: thrownMessage(request.tool, Cause.squash(called.cause)),
          };

        const result = called.value;
        const text = textOf(result);

        return result.isError
          ? { ok: false, code: "tool_error", message: text }
          : { ok: true, output: outputOf(text) };
      }

      const tool = (yield* appTools(caller)).find(
        (candidate) =>
          candidate.connectionId === request.connectionId && candidate.name === request.tool,
      );

      if (!tool)
        return {
          ok: false,
          code: "unknown_tool",
          message: `${request.connectionId} has no tool ${request.tool}, or it is not connected.`,
        };

      if (!tool.readOnly)
        return {
          ok: false,
          code: "approval_required",
          message: `${request.tool} changes data in ${request.connectionId}, so it is not tried. Use it in a step and run a preview.`,
        };

      const answer = yield* deps.apps
        .call(caller, tool.connectionId, tool.name, input)
        .pipe(
          Effect.catchDefect((cause) =>
            Effect.succeed({ isError: true, text: thrownMessage(request.tool, cause) }),
          ),
        );

      return answer.isError
        ? { ok: false, code: "tool_error", message: answer.text }
        : { ok: true, output: outputOf(answer.text) };
    }),
  };
}

export type WorkflowTools = ReturnType<typeof makeWorkflowTools>;
