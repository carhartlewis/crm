import { Effect, Layer, Option, Schema } from "effect";
import { HttpEffect, HttpRouter } from "effect/http";
import { Auth } from "../services/Auth.ts";
import { Connections } from "../services/Connections.ts";
import { CompTools } from "../services/comp-tools.ts";
import { Kv } from "../services/Kv.ts";
import { WorkflowEngine } from "../services/WorkflowEngine.ts";
import { stepAppTools } from "../services/workflow-app-tools.ts";
import { makeStepTool, readStepToolBody } from "../services/workflow-step-tool.ts";

/**
 * The workflow engine's raw agent routes (spec 5.1, 5.2):
 * - `POST /api/agent/workflows/settle`: the `comp` agent's `workflow-settle` hook, with a token
 *   the agent signed for an agent step's session (origin `workflow`).
 * - `POST /api/agent/workflows/step-tool`: step code's `comp` SDK, with a step token.
 */

const noStore = { "cache-control": "no-store" };

const Settle = Schema.Struct({
  runId: Schema.String.check(Schema.isMaxLength(64)),
  nodeKey: Schema.String.check(Schema.isMaxLength(64)),
  itemIndex: Schema.optional(Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))),
  sessionId: Schema.String.check(Schema.isMaxLength(200)),
  outcome: Schema.String.check(Schema.isMaxLength(40)),
});

const decodeSettle = Schema.decodeUnknownOption(Settle);

export const WorkflowAgentRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const auth = yield* Auth;
    const engine = yield* WorkflowEngine;
    const kv = yield* Kv;
    const compTools = yield* CompTools;
    const connections = yield* Connections;

    const settle = auth.protectMcp(async (request, principal) => {
      if (principal.agentOrigin !== "workflow")
        return Response.json(
          { message: "Only a workflow session settles a step" },
          { status: 403 },
        );

      const body = Option.getOrNull(decodeSettle(await request.json().catch(() => null)));

      if (body === null) return Response.json({ message: "Invalid request" }, { status: 400 });

      const result = await engine.settle(principal.workspaceId, {
        runId: body.runId,
        nodeKey: body.nodeKey,
        itemIndex: body.itemIndex ?? null,
        sessionId: body.sessionId,
        outcome: body.outcome,
      });

      return result.ok
        ? new Response(null, { status: 204, headers: noStore })
        : Response.json({ message: result.message }, { status: result.status, headers: noStore });
    });

    yield* router.add("POST", "/api/agent/workflows/settle", () =>
      HttpEffect.fromWebHandler(settle),
    );

    const stepTool = makeStepTool({
      kv,
      compTools: (caller) =>
        compTools.forCaller({
          userId: caller.userId,
          workspaceId: caller.workspaceId,
          origin: "workflow",
        }),
      // A grant names one workspace connection; the step opens that one (spec 9.1.4).
      apps: stepAppTools(connections),
      runLive: engine.runLive,
    });

    const stepToolHandler = auth.protectMcp(
      async (request, principal) => {
        const { step } = principal;

        if (!step)
          return Response.json(
            { ok: false, error: "A step token is required", code: "unauthorized" },
            { status: 403 },
          );

        const body = await readStepToolBody(request);

        if (body === null)
          return Response.json(
            { ok: false, error: "Invalid request", code: "bad_request" },
            { status: 400 },
          );

        const answer = await stepTool(
          { userId: principal.userId, workspaceId: principal.workspaceId, step },
          body,
        );

        return Response.json(answer, { headers: noStore });
      },
      { steps: true },
    );

    yield* router.add("POST", "/api/agent/workflows/step-tool", () =>
      HttpEffect.fromWebHandler(stepToolHandler),
    );
  }),
);
