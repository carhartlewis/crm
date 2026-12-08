import { decodeCaptureFacts } from "@comp/core/evidence-capture";
import { Effect, Option, Result } from "effect";
import { HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { EvidenceCaptures } from "../../domains/browser-evidence/captures/evidence-captures.ts";
import { Chats } from "../../domains/chats/chats.ts";
import { CompTools } from "../../domains/comp-tools/comp-tools.ts";
import { type AgentResult, Memory } from "../../domains/memory/memory.ts";
import { Skills } from "../../domains/skills/skills.ts";
import { WorkflowEngine } from "../../domains/workflows/engine/workflow-engine.ts";
import { decodeStepToolBody, StepTool } from "../../domains/workflows/workflow-step-tool.ts";
import { AgentCaller } from "./agent-token.ts";
import { StepToolBadRequest } from "./agent-api.ts";
import {
  BadRequest,
  failureFor,
  Missing,
  Refused,
  ServerFailure,
  Unprocessable,
  UpstreamFailure,
} from "./failures.ts";
import { InternalAgentApi } from "./internal-api.ts";

/** A memory result: its value (an empty 204 when none), or its refusal with the rule's status. */
const answer = <T>(result: AgentResult<T>) =>
  result.ok
    ? Effect.succeed(
        result.value === null ? HttpServerResponse.empty({ status: 204 }) : result.value,
      )
    : Effect.fail(failureFor(result.status, result.message));

/** Runs a memory call as the token's caller. */
const as = <T>(call: (caller: typeof AgentCaller.Service) => Effect.Effect<AgentResult<T>>) =>
  Effect.flatMap(AgentCaller, (caller) => Effect.flatMap(call(caller), answer));

/** Memory for the eve agent (ADR 0014). The token names the workspace; the agent never sees the store's key. */
export const AgentMemoryHandlers = HttpApiBuilder.group(
  InternalAgentApi,
  "agentMemory",
  Effect.fn(function* (handlers) {
    const memory = yield* Memory;

    return handlers
      .handle("recall", ({ payload }) => as((caller) => memory.agent.recall(caller, payload.query)))
      .handle("search", ({ payload }) => as((caller) => memory.agent.search(caller, payload)))
      .handle("remember", ({ payload }) => as((caller) => memory.agent.remember(caller, payload)))
      .handle("forget", ({ payload }) => as((caller) => memory.agent.forget(caller, payload)))
      .handle("companies", () => as(memory.agent.companies));
  }),
);

/** The member's skills and context, and chat titles and kinds, for the agent (ADR 0018, 0064). */
export const AgentContextHandlers = HttpApiBuilder.group(
  InternalAgentApi,
  "agentContext",
  Effect.fn(function* (handlers) {
    const skills = yield* Skills;
    const compTools = yield* CompTools;
    const chats = yield* Chats;

    return handlers
      .handle("skills", () => Effect.flatMap(AgentCaller, skills.forAgent))
      .handle("context", () =>
        Effect.flatMap(Effect.flatMap(AgentCaller, compTools.contextFor), (context) =>
          context === null
            ? Effect.fail(new Refused({ message: "Not a member of this workspace" }))
            : Effect.succeed(context),
        ),
      )
      .handle("chatTitle", ({ payload }) =>
        Effect.flatMap(AgentCaller, (caller) =>
          chats.titleFromAgent(caller, payload.sessionId, payload.title),
        ),
      )
      .handle("chatActivity", ({ payload }) =>
        Effect.flatMap(AgentCaller, (caller) =>
          chats.kindFromAgent(caller, payload.sessionId, payload.tools),
        ),
      );
  }),
);

/**
 * The agent's capture upload (ADR 0058): the browser tool sends the PNG its browser made and the
 * facts it read from that browser. The model never makes the file; the API hashes it, stamps it
 * and keeps it. Members read captures through `CompApi`.
 */
export const AgentCapturesHandlers = HttpApiBuilder.group(
  InternalAgentApi,
  "agentCaptures",
  Effect.fn(function* (handlers) {
    const captures = yield* EvidenceCaptures;
    const chats = yield* Chats;

    return handlers.handle("upload", ({ payload }) =>
      Effect.gen(function* () {
        const caller = yield* AgentCaller;
        const facts = decodeCaptureFacts(payload.facts);

        if (Result.isFailure(facts))
          return yield* new BadRequest({ message: "The capture's facts are not valid." });

        const png = yield* Effect.try({
          try: () => Uint8Array.fromBase64(payload.png),
          catch: () => new BadRequest({ message: "The capture is not valid base64." }),
        });

        const created = yield* captures
          .upload(caller, {
            evidenceId: payload.evidence_id ?? null,
            originId: payload.origin_id ?? null,
            png,
            facts: facts.success,
          })
          .pipe(
            Effect.catchTag("NotWorkspaceMember", (refused) =>
              Effect.fail(new Refused({ message: refused.message })),
            ),
            Effect.catchTag("CaptureRefused", (refused) =>
              Effect.fail(new Unprocessable({ message: refused.message })),
            ),
            Effect.catchDefect((cause) =>
              Effect.logWarning("evidence captures: an upload failed", cause).pipe(
                Effect.andThen(
                  Effect.fail(
                    new ServerFailure({ message: "The capture could not be stored. Try again." }),
                  ),
                ),
              ),
            ),
          );

        // A capture made in a chat makes it an evidence chat (ADR 0064). The capture is stored
        // already, so a failure here only logs.
        if (payload.origin_id)
          yield* chats
            .kindFromCapture(caller, payload.origin_id)
            .pipe(
              Effect.catchDefect((cause) =>
                Effect.logWarning("chats: raising a chat's kind after a capture failed", cause),
              ),
            );

        return {
          id: created.id,
          sha256: created.sha256,
          captured_at: created.capturedAt,
          received_at: created.receivedAt,
          timestamped: created.timestamped,
        };
      }),
    );
  }),
);

/** The `comp` agent's `workflow-settle` hook (spec 5.1). */
export const WorkflowSettleHandlers = HttpApiBuilder.group(
  InternalAgentApi,
  "workflowSettle",
  Effect.fn(function* (handlers) {
    const engine = yield* WorkflowEngine;

    return handlers.handle("settle", ({ payload }) =>
      Effect.gen(function* () {
        const caller = yield* AgentCaller;

        const result = yield* engine.settle(caller.workspaceId, {
          runId: payload.runId,
          nodeKey: payload.nodeKey,
          itemIndex: payload.itemIndex ?? null,
          sessionId: payload.sessionId,
          outcome: payload.outcome,
        });

        if (!result.ok)
          return yield* result.status === 404
            ? new Missing({ message: result.message })
            : new UpstreamFailure({ message: result.message });
      }),
    );
  }),
);

/** Step code's `comp` SDK (spec 5.2), with a step token. */
export const StepToolHandlers = HttpApiBuilder.group(
  InternalAgentApi,
  "stepTool",
  Effect.fn(function* (handlers) {
    const stepTool = yield* StepTool;

    return handlers.handle("call", ({ payload }) =>
      Effect.gen(function* () {
        const { userId, workspaceId, step } = yield* AgentCaller;
        const body = decodeStepToolBody(payload);

        if (Option.isNone(body) || !step)
          return yield* new StepToolBadRequest({
            ok: false,
            error: "Invalid request",
            code: "bad_request",
          });

        return yield* stepTool.handle({ userId, workspaceId, step }, body.value);
      }),
    );
  }),
);
