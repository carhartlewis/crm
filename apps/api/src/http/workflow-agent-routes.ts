import { createGateway, type Gateway } from "@comp/integrations/gateway";
import { isJsonObject, type JsonObject, type JsonValue } from "@comp/workflows/json";
import { Effect, Layer, Option, Schema } from "effect";
import { HttpEffect, HttpRouter } from "effect/http";
import { Auth, type McpPrincipal } from "../services/Auth.ts";
import { Connections } from "../services/Connections.ts";
import { CompTools } from "../services/comp-tools.ts";
import { Kv } from "../services/Kv.ts";
import { WorkflowEngine } from "../services/WorkflowEngine.ts";
import {
  type AppTools,
  makeStepTool,
  readStepToolBody,
  type StepCaller,
} from "../services/workflow-step-tool.ts";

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

/** The JSON-RPC answers the step gateway reads from the connected-app gateway. */
const ToolList = Schema.Struct({
  result: Schema.Struct({
    tools: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        annotations: Schema.optional(
          Schema.Struct({ readOnlyHint: Schema.optional(Schema.Boolean) }),
        ),
      }),
    ),
  }),
});

const ToolCall = Schema.Struct({
  result: Schema.Struct({
    isError: Schema.optional(Schema.Boolean),
    content: Schema.Array(
      Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) }),
    ),
  }),
});

const decodeToolList = Schema.decodeUnknownOption(Schema.fromJsonString(ToolList));
const decodeToolCall = Schema.decodeUnknownOption(Schema.fromJsonString(ToolCall));

/** The JSON bodies of an answer: the body itself, or the `data:` lines of an event stream. */
async function rpcBodies(response: Response): Promise<string[]> {
  const text = await response.text();

  if (!(response.headers.get("content-type") ?? "").includes("text/event-stream")) return [text];

  return text
    .split("\n")
    .flatMap((line) => (line.startsWith("data:") ? [line.slice(5).trim()] : []));
}

/** The first body that decodes, or none. */
function firstOf<A>(bodies: readonly string[], decode: (body: string) => Option.Option<A>) {
  for (const body of bodies) {
    const found = Option.getOrNull(decode(body));

    if (found) return found;
  }

  return null;
}

const prefix = (connectionId: string) => `${connectionId}__`;

/** The tools/call arguments: the step's input when it is a JSON object, else none. */
const argumentsOf = (input: JsonValue) => (isJsonObject(input) ? input : {});

/** Calls the connected-app gateway as the step's member, through MCP JSON-RPC. */
function gatewayApps(gateway: Gateway<McpPrincipal>): AppTools {
  const rpc = async (
    caller: StepCaller,
    request:
      | { readonly method: "tools/list" }
      | { readonly method: "tools/call"; readonly params: JsonObject },
  ) => {
    const web = new Request("http://api.internal/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: request.method,
        params: request.method === "tools/call" ? request.params : {},
      }),
    });

    return rpcBodies(
      await gateway.fetch(web, {
        userId: caller.userId,
        workspaceId: caller.workspaceId,
        origin: "workflow",
      }),
    );
  };

  return {
    list: async (caller, connectionId) => {
      const answer = firstOf(await rpc(caller, { method: "tools/list" }), decodeToolList);

      const mine = (answer?.result.tools ?? []).flatMap((tool) =>
        tool.name.startsWith(prefix(connectionId))
          ? [
              {
                name: tool.name.slice(prefix(connectionId).length),
                readOnly: tool.annotations?.readOnlyHint === true,
              },
            ]
          : [],
      );

      return mine.length > 0 ? mine : null;
    },
    call: async (caller, connectionId, tool, input) => {
      const answer = firstOf(
        await rpc(caller, {
          method: "tools/call",
          params: { name: `${prefix(connectionId)}${tool}`, arguments: argumentsOf(input) },
        }),
        decodeToolCall,
      );

      if (!answer) return { isError: true, text: `${tool} gave no answer.` };

      const text = answer.result.content
        .flatMap((part) => (part.text === undefined ? [] : [part.text]))
        .join("\n");

      return { isError: answer.result.isError === true, text };
    },
  };
}

export const WorkflowAgentRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const auth = yield* Auth;
    const engine = yield* WorkflowEngine;
    const kv = yield* Kv;
    const compTools = yield* CompTools;
    const connections = yield* Connections;

    const gateway = createGateway<McpPrincipal>({
      // Connected apps only: CRM tools go through `compTools` with their own grants.
      connections: connections.gatewayConnections,
      fetch: connections.oauth.fetch,
      onError: (error, integration) => {
        Effect.runFork(Effect.logWarning(`workflows: gateway ${integration} failed`, error));
      },
    });

    yield* Effect.addFinalizer(() => Effect.promise(() => gateway.close()));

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
      apps: gatewayApps(gateway),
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
