import { DraftOps } from "../../domains/workflows/workflow-draft.ts";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware } from "effect/http-api";
import { type AgentCaller, BodyHint } from "./agent-token.ts";
import { noStore } from "./failures.ts";

/**
 * The `workflows` agent's routes (ADR 0038, spec 6), with the `comp1.` token it signs for its
 * caller (origin `workflow-editor`). The token names the chat's one workflow; the API checks the
 * token, the membership and the member's rights on the workflow on every call. Every answer is
 * `{ message, code }` on failure (plus `problems` when there are some) and never cached.
 */

const Problems = Schema.Array(Schema.Struct({ path: Schema.String, message: Schema.String }));

const failure = <const Code extends string>(code: Code) => ({
  message: Schema.String,
  code: Schema.Literal(code),
  problems: Schema.optionalKey(Problems),
});

export class EditorInvalid extends Schema.Error<EditorInvalid>("EditorInvalid")(
  failure("invalid"),
  { httpApiStatus: 400 },
) {}

/** `forbidden`, or `locked` when the change touched a system check's locked parts (ADR 0057). */
export class EditorForbidden extends Schema.Error<EditorForbidden>("EditorForbidden")(
  { ...failure("forbidden"), code: Schema.Literals(["forbidden", "locked"]) },
  { httpApiStatus: 403 },
) {}

export class EditorNotFound extends Schema.Error<EditorNotFound>("EditorNotFound")(
  failure("not_found"),
  { httpApiStatus: 404 },
) {}

export class EditorUnavailable extends Schema.Error<EditorUnavailable>("EditorUnavailable")(
  failure("unavailable"),
  { httpApiStatus: 502 },
) {}

/**
 * Only workflow editor tokens, for the workflow in the path. Editor tokens reach only these
 * routes, and these routes only editor tokens.
 */
export class EditorToken extends HttpApiMiddleware.Service<
  EditorToken,
  { provides: AgentCaller }
>()("@comp/api/http/EditorToken", { error: [noStore(EditorInvalid), noStore(EditorForbidden)] }) {}

const Workflow = { id: Schema.String };

const EditorFailures = [noStore(EditorNotFound), noStore(EditorUnavailable)];

export class WorkflowEditorApi extends HttpApiGroup.make("workflowEditor")
  .add(
    HttpApiEndpoint.get("get", "/:id", {
      params: Workflow,
      success: Schema.Unknown,
      error: EditorFailures,
    }),
    HttpApiEndpoint.get("step", "/:id/steps/:key", {
      params: { ...Workflow, key: Schema.String },
      success: Schema.Unknown,
      error: EditorFailures,
    }),
    HttpApiEndpoint.post("draft", "/:id/draft", {
      params: Workflow,
      payload: DraftOps,
      success: Schema.Unknown,
      error: EditorFailures,
    }).annotate(BodyHint, "Send { ops: DraftOp[] } with 1 to 50 operations."),
    HttpApiEndpoint.post("undo", "/:id/draft/undo", {
      params: Workflow,
      success: Schema.Unknown,
      error: EditorFailures,
    }),
    HttpApiEndpoint.get("tools", "/:id/tools", {
      params: Workflow,
      success: Schema.Unknown,
      error: EditorFailures,
    }),
    HttpApiEndpoint.post("tryTool", "/:id/try-tool", {
      params: Workflow,
      payload: Schema.Struct({
        tool: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
        connectionId: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
        input: Schema.optional(Schema.Json),
      }),
      success: Schema.Unknown,
      error: EditorFailures,
    }).annotate(BodyHint, "Send { tool, connectionId?, input }."),
    HttpApiEndpoint.get("sdkTypes", "/:id/sdk-types", {
      params: Workflow,
      success: Schema.Struct({ dts: Schema.String }),
      error: EditorFailures,
    }),
    HttpApiEndpoint.post("preview", "/:id/preview", {
      params: Workflow,
      // No body, or `null`, previews with no input.
      payload: Schema.NullishOr(Schema.Struct({ input: Schema.optional(Schema.JsonObject) })),
      success: Schema.Struct({ runId: Schema.String }),
      error: EditorFailures,
    }).annotate(BodyHint, "Send { input? } with input as an object."),
    HttpApiEndpoint.get("latestRun", "/:id/runs/latest", {
      params: Workflow,
      query: {
        preview: Schema.optional(Schema.String),
        waitSeconds: Schema.optional(Schema.String),
      },
      success: Schema.Unknown,
      error: EditorFailures,
    }),
    HttpApiEndpoint.get("run", "/:id/runs/:runId", {
      params: { ...Workflow, runId: Schema.String },
      query: { waitSeconds: Schema.optional(Schema.String) },
      success: Schema.Unknown,
      error: EditorFailures,
    }),
    HttpApiEndpoint.post("publish", "/:id/publish", {
      params: Workflow,
      payload: Schema.Struct({
        note: Schema.String,
        draftVersion: Schema.optional(Schema.String),
        draftRevision: Schema.optional(Schema.Number),
      }),
      success: Schema.Struct({ revision: Schema.Number }),
      error: EditorFailures,
    }).annotate(BodyHint, "Send { note, draftVersion }."),
    HttpApiEndpoint.post("pause", "/:id/pause", {
      params: Workflow,
      success: Schema.Struct({ status: Schema.Literal("paused") }),
      error: EditorFailures,
    }),
    HttpApiEndpoint.post("resume", "/:id/resume", {
      params: Workflow,
      success: Schema.Struct({ status: Schema.Literal("active") }),
      error: EditorFailures,
    }),
  )
  .middleware(EditorToken)
  .prefix("/api/agent/workflows") {}
