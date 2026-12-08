import { AgentUnavailable, Forbidden, Invalid, NoActiveWorkspace, NotFound } from "@comp/core/api";
import { CHAT_KIND_TOOL_NAME_MAX, CHAT_KIND_TOOLS_MAX } from "@comp/core/chat";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware, HttpApiSchema } from "effect/http-api";
import { AgentCaller, BodyHint } from "./agent-token.ts";
import {
  answeredWith,
  BadRequest,
  Missing,
  noStore,
  Refused,
  ServerFailure,
  Unprocessable,
  UpstreamFailure,
} from "./failures.ts";

/**
 * The agent's own endpoints (ADR 0014, 0018, 0058, 0064, spec 5.1, 5.2), called with the
 * gateway's tokens: memory, the member's skills and context, chat titles and kinds, browser
 * captures, and the workflow engine's settle hook and step gateway. Not part of the client-safe
 * `CompApi`.
 */

/** A chat token, an OAuth token, or a workflow step's session token. */
export class AgentToken extends HttpApiMiddleware.Service<AgentToken, { provides: AgentCaller }>()(
  "@comp/api/http/AgentToken",
  { error: BadRequest },
) {}

/** An agent step session's token (origin `workflow`): only it settles a step. */
export class SettleToken extends HttpApiMiddleware.Service<
  SettleToken,
  { provides: AgentCaller }
>()("@comp/api/http/SettleToken", { error: [BadRequest, Refused] }) {}

/** The step runner's refusals: `{ ok: false, error, code }`, as `StepToolResponse` reads them. */
export class StepToolBadRequest extends Schema.Error<StepToolBadRequest>("StepToolBadRequest")(
  { ok: Schema.Literal(false), error: Schema.String, code: Schema.Literal("bad_request") },
  { httpApiStatus: 400 },
) {}

export class StepToolRefused extends Schema.Error<StepToolRefused>("StepToolRefused")(
  { ok: Schema.Literal(false), error: Schema.String, code: Schema.Literal("unauthorized") },
  { httpApiStatus: 403 },
) {}

/** Only a step token (spec 5.2): its step reaches the step gateway, and nothing else does. */
export class StepToken extends HttpApiMiddleware.Service<StepToken, { provides: AgentCaller }>()(
  "@comp/api/http/StepToken",
  { error: [StepToolBadRequest, StepToolRefused] },
) {}

/** A record the agent reads or writes; at most one is set. */
const Target = {
  companyId: Schema.optional(Schema.String),
  contactId: Schema.optional(Schema.String),
  dealId: Schema.optional(Schema.String),
};

/** A memory answer: the value, or an empty 204 when there is none. */
const MemoryAnswer = [Schema.Unknown, HttpApiSchema.NoContent] as const;

/** What memory refuses, with the status its rule names. */
const MemoryRefusals = [Refused, Missing, UpstreamFailure];

export class AgentMemoryApi extends HttpApiGroup.make("agentMemory")
  .add(
    HttpApiEndpoint.post("recall", "/recall", {
      payload: Schema.Struct({ query: Schema.String }),
      success: MemoryAnswer,
      error: MemoryRefusals,
    }),
    HttpApiEndpoint.post("search", "/search", {
      payload: Schema.Struct({
        ...Target,
        scope: Schema.optional(Schema.Literal("personal")),
        query: Schema.String,
      }),
      success: MemoryAnswer,
      error: MemoryRefusals,
    }),
    HttpApiEndpoint.post("remember", "/remember", {
      payload: Schema.Struct({
        scope: Schema.optional(Schema.Literal("personal")),
        ...Target,
        text: Schema.String,
        kind: Schema.Literals(["agent_fact", "email"]),
        replaces: Schema.optional(Schema.String),
      }),
      success: MemoryAnswer,
      error: MemoryRefusals,
    }),
    HttpApiEndpoint.post("forget", "/forget", {
      payload: Schema.Struct({ ...Target, factId: Schema.String }),
      success: MemoryAnswer,
      error: MemoryRefusals,
    }),
    HttpApiEndpoint.get("companies", "/companies", {
      success: MemoryAnswer,
      error: MemoryRefusals,
    }),
  )
  .middleware(AgentToken)
  .prefix("/api/agent/memory") {}

/** A chat-proxy failure: the contract's body, private and per cookie, as the proxy sends it. */
const proxied = <S extends Schema.Top>(self: S) =>
  answeredWith(self, { "cache-control": "no-store", vary: "Cookie" });

/** What the chat endpoints answer, as the chat proxy does. */
const ChatRefusals = [
  proxied(Invalid),
  proxied(Schema.Union([NoActiveWorkspace, Forbidden]).annotate({ httpApiStatus: 403 })),
  proxied(NotFound),
  proxied(AgentUnavailable),
];

/** The tools one turn called, by name (ADR 0064). */
const ChatActivity = Schema.Struct({
  sessionId: Schema.String,
  tools: Schema.Array(Schema.String.check(Schema.isMaxLength(CHAT_KIND_TOOL_NAME_MAX))).check(
    Schema.isMaxLength(CHAT_KIND_TOOLS_MAX),
  ),
});

export class AgentContextApi extends HttpApiGroup.make("agentContext")
  .add(
    /** The workspace's enabled skills. */
    HttpApiEndpoint.get("skills", "/skills", { success: Schema.Unknown }),
    /** Who the agent works for: the member and their workspace's name and website. */
    HttpApiEndpoint.get("context", "/context", { success: Schema.Unknown, error: Refused }),
    /** The agent names a chat after its first turn (ADR 0018). */
    HttpApiEndpoint.post("chatTitle", "/chats/title", {
      payload: Schema.Struct({ sessionId: Schema.String, title: Schema.String }),
      error: ChatRefusals,
    }),
    /** The tools a chat's turn used, which can raise the chat's kind (ADR 0064). */
    HttpApiEndpoint.post("chatActivity", "/chats/activity", {
      payload: ChatActivity,
      error: ChatRefusals,
    }),
  )
  .middleware(AgentToken)
  .prefix("/api/agent") {}

/** The capture the agent's browser made (ADR 0058). */
const CaptureUpload = Schema.Struct({
  evidence_id: Schema.optional(Schema.NullOr(Schema.String)),
  /** The chat the capture was made in. */
  origin_id: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(64)))),
  /** The PNG, base64. */
  png: Schema.String,
  facts: Schema.Unknown,
});

export class AgentCapturesApi extends HttpApiGroup.make("agentCaptures")
  .add(
    HttpApiEndpoint.post("upload", "/captures", {
      payload: CaptureUpload,
      success: Schema.Struct({
        id: Schema.String,
        sha256: Schema.String,
        captured_at: Schema.String,
        received_at: Schema.String,
        timestamped: Schema.Boolean,
      }),
      error: [Refused, Unprocessable, ServerFailure],
    }).annotate(BodyHint, "Send png (base64) and facts."),
  )
  .middleware(AgentToken)
  .prefix("/api/agent/evidence") {}

const Settle = Schema.Struct({
  runId: Schema.String.check(Schema.isMaxLength(64)),
  nodeKey: Schema.String.check(Schema.isMaxLength(64)),
  itemIndex: Schema.optional(Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))),
  sessionId: Schema.String.check(Schema.isMaxLength(200)),
  outcome: Schema.String.check(Schema.isMaxLength(40)),
});

/** The `comp` agent's `workflow-settle` hook, with an agent step session's token. */
export class WorkflowSettleApi extends HttpApiGroup.make("workflowSettle")
  .add(
    HttpApiEndpoint.post("settle", "/settle", {
      payload: Settle,
      error: [noStore(Missing), noStore(UpstreamFailure)],
    }),
  )
  .middleware(SettleToken)
  .prefix("/api/agent/workflows") {}

/** Step code's `comp` SDK; the body is the runner's, decoded by the step tool. */
export class StepToolApi extends HttpApiGroup.make("stepTool")
  .add(
    HttpApiEndpoint.post("call", "/step-tool", {
      payload: Schema.Unknown,
      success: Schema.Unknown,
    }),
  )
  .middleware(StepToken)
  .prefix("/api/agent/workflows") {}
