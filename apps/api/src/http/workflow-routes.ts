import {
  AgentUnavailable,
  CompApi,
  CurrentSession,
  CurrentUser,
  Forbidden,
  Invalid,
  NoActiveWorkspace,
  NotFound,
  Unauthorized,
  WorkflowProblems,
} from "@comp/core/api";
import { createGateway, type Gateway } from "@comp/integrations/gateway";
import type { JsonObject, JsonValue } from "@comp/workflows/json";
import { Effect, Layer, Option, Result, Schema } from "effect";
import { HttpEffect, HttpRouter } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { Auth, type McpPrincipal } from "../services/Auth.ts";
import { Connections } from "../services/Connections.ts";
import { CompTools } from "../services/comp-tools.ts";
import { type WorkflowActor, type WorkflowFailure, Workflows } from "../services/Workflows.ts";
import { decodeDraftOps } from "../services/workflow-draft.ts";
import { type AppTool, makeWorkflowTools, type ToolCaller } from "../services/workflow-tools.ts";

/**
 * Workflows over HTTP (spec 6, 8):
 * - the `workflows` HttpApi group for the browser (`/api/workflows/*`);
 * - the `workflows` agent's raw routes (`/api/agent/workflows/:id/*`), with the `comp1.` token it
 *   signs for its caller (origin `workflow-editor`). The workflow id in the path comes from the
 *   chat's caller headers, never from the model; the API checks the token, the membership and
 *   the member's rights on the workflow on every call;
 * - the browser proxy to the agent's chat (`/api/workflows/:id/agent/*`), which forwards only the
 *   member's own session.
 */

/** The member as a workflow handler sees them. */
const actor = Effect.gen(function* () {
  const user = yield* CurrentUser;
  const session = yield* CurrentSession;

  return {
    userId: user.id,
    activeWorkspaceId: session.activeWorkspaceId,
    name: user.name,
    email: user.email,
  } satisfies WorkflowActor;
});

/** Runs a service call as the member. */
const as = <A>(fn: (who: WorkflowActor) => Effect.Effect<A, WorkflowFailure>) =>
  Effect.flatMap(actor, fn);

export const WorkflowsHandlers = HttpApiBuilder.group(CompApi, "workflows", (handlers) =>
  Effect.gen(function* () {
    const workflows = yield* Workflows;

    return handlers
      .handle("create", ({ payload }) => as((who) => workflows.create(who, payload)))
      .handle("get", ({ params }) => as((who) => workflows.get(who, params.id)))
      .handle("update", ({ params, payload }) =>
        as((who) => workflows.update(who, params.id, payload)),
      )
      .handle("stepCode", ({ params }) =>
        as((who) =>
          workflows
            .stepCode(who, params.id, params.key)
            .pipe(Effect.map(({ key, code }) => ({ key, code }))),
        ),
      )
      .handle("publish", ({ params, payload }) =>
        as((who) =>
          workflows.publish(who, params.id, payload.note, {
            draftVersion: payload.draftVersion,
            draftRevision: payload.draftRevision,
          }),
        ),
      )
      .handle("versions", ({ params }) => as((who) => workflows.versions(who, params.id)))
      .handle("version", ({ params }) =>
        as((who) => workflows.version(who, params.id, params.versionId)),
      )
      .handle("restoreVersion", ({ params }) =>
        as((who) => workflows.restoreVersion(who, params.id, params.versionId)),
      )
      .handle("compare", ({ params, query }) =>
        as((who) => workflows.compare(who, params.id, query.against ?? "draft")),
      )
      .handle("reset", ({ params }) => as((who) => workflows.reset(who, params.id)))
      .handle("pause", ({ params }) => as((who) => workflows.setStatus(who, params.id, "pause")))
      .handle("resume", ({ params }) => as((who) => workflows.setStatus(who, params.id, "resume")))
      .handle("archive", ({ params }) =>
        as((who) => workflows.setStatus(who, params.id, "archive")),
      )
      .handle("bulk", ({ payload }) =>
        as((who) => workflows.bulk(who, payload.action, payload.ids)),
      )
      .handle("run", ({ params, payload }) => as((who) => workflows.run(who, params.id, payload)))
      .handle("preview", ({ params, payload }) =>
        as((who) => workflows.preview(who, params.id, payload.input)),
      )
      .handle("runDetail", ({ params }) =>
        as((who) => workflows.runDetail(who, params.id, params.runId)),
      )
      .handle("cancelRun", ({ params }) =>
        as((who) => workflows.cancelRun(who, params.id, params.runId)),
      )
      .handle("subjectRuns", ({ params }) =>
        as((who) => workflows.subjectRuns(who, params.kind, params.subjectId)),
      )
      .handle("chat", ({ params }) => as((who) => workflows.chat(who, params.id)));
  }),
);

const noStore = { "cache-control": "no-store" };

/** The agent-facing error body: `{ message, code }`, plus `problems` when there are some. */
function agentFailure(error: WorkflowFailure) {
  const [status, code] =
    error instanceof NotFound
      ? [404, "not_found"]
      : error instanceof Forbidden || error instanceof NoActiveWorkspace
        ? [403, "forbidden"]
        : error instanceof AgentUnavailable
          ? [502, "unavailable"]
          : [400, "invalid"];

  return Response.json(
    error instanceof WorkflowProblems
      ? { message: error.message, code, problems: error.problems }
      : { message: error.message, code },
    { status, headers: noStore },
  );
}

const ok = <B>(body: B) => Response.json(body, { headers: noStore });

/** The agent's answer: the call's value in the contract's form, or its typed error. */
async function answer<A, B>(effect: Effect.Effect<A, WorkflowFailure>, reply: (value: A) => B) {
  const result = await Effect.runPromise(Effect.result(effect));

  return Result.isSuccess(result) ? ok(reply(result.success)) : agentFailure(result.failure);
}

const invalid = (message: string) =>
  Response.json({ message, code: "invalid" }, { status: 400, headers: noStore });

const TryTool = Schema.Struct({
  tool: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  connectionId: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  input: Schema.optional(Schema.Json),
});

const Note = Schema.Struct({
  note: Schema.String,
  draftVersion: Schema.optional(Schema.String),
  draftRevision: Schema.optional(Schema.Number),
});

const PreviewBody = Schema.Struct({ input: Schema.optional(Schema.JsonObject) });

const decodeTryTool = Schema.decodeUnknownOption(TryTool);
const decodeNote = Schema.decodeUnknownOption(Note);
const decodePreview = Schema.decodeUnknownOption(PreviewBody);

/** A path segment decoded; null when its escapes are broken. */
const segment = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
};

/** The routes the agent calls, after `/api/agent/workflows/:id`. */
const AGENT_ROUTE = /^\/api\/agent\/workflows\/([^/]+)(\/.*)?$/;

/** A JSON body, or null when it is missing or not JSON. */
async function bodyOf(request: Request): Promise<JsonValue | null> {
  const text = await request.text().catch(() => "");

  if (text === "") return null;

  try {
    const json: JsonValue = JSON.parse(text);

    return json;
  } catch {
    return null;
  }
}

/** `?waitSeconds=` as a whole number of seconds, 0 to 120. */
const waitOf = (url: URL) => {
  const seconds = Number.parseInt(url.searchParams.get("waitSeconds") ?? "0", 10);

  return Number.isFinite(seconds) ? Math.min(Math.max(seconds, 0), 120) : 0;
};

/** The JSON-RPC answers read from the connected-app gateway. */
const AppToolList = Schema.Struct({
  result: Schema.Struct({
    tools: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.optional(Schema.String),
        inputSchema: Schema.optional(Schema.JsonObject),
        annotations: Schema.optional(
          Schema.Struct({ readOnlyHint: Schema.optional(Schema.Boolean) }),
        ),
      }),
    ),
  }),
});

const AppToolCall = Schema.Struct({
  result: Schema.Struct({
    isError: Schema.optional(Schema.Boolean),
    content: Schema.Array(
      Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) }),
    ),
  }),
});

const decodeAppToolList = Schema.decodeUnknownOption(Schema.fromJsonString(AppToolList));
const decodeAppToolCall = Schema.decodeUnknownOption(Schema.fromJsonString(AppToolCall));

/** The JSON bodies of an MCP answer: the body itself, or the `data:` lines of an event stream. */
async function rpcBodies(response: Response): Promise<string[]> {
  const text = await response.text();

  if (!(response.headers.get("content-type") ?? "").includes("text/event-stream")) return [text];

  return text
    .split("\n")
    .flatMap((line) => (line.startsWith("data:") ? [line.slice(5).trim()] : []));
}

function firstOf<A>(bodies: readonly string[], decode: (body: string) => Option.Option<A>) {
  for (const body of bodies) {
    const found = Option.getOrNull(decode(body));

    if (found) return found;
  }

  return null;
}

/** The member's connected-app tools through the gateway (ADR 0013), as MCP JSON-RPC. */
function gatewayAppTools(gateway: Gateway<McpPrincipal>) {
  const rpc = async (caller: ToolCaller, method: string, params: JsonObject) =>
    rpcBodies(
      await gateway.fetch(
        new Request("http://api.internal/api/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        }),
        { userId: caller.userId, workspaceId: caller.workspaceId, origin: "workflow" },
      ),
    );

  return {
    list: async (caller: ToolCaller): Promise<AppTool[]> => {
      const listed = firstOf(await rpc(caller, "tools/list", {}), decodeAppToolList);

      return (listed?.result.tools ?? []).flatMap((tool) => {
        const split = tool.name.indexOf("__");

        if (split <= 0) return [];

        return [
          {
            connectionId: tool.name.slice(0, split),
            name: tool.name.slice(split + 2),
            description: tool.description ?? "",
            inputSchema: tool.inputSchema ?? { type: "object" },
            readOnly: tool.annotations?.readOnlyHint === true,
          },
        ];
      });
    },
    call: async (caller: ToolCaller, connectionId: string, tool: string, input: JsonObject) => {
      const called = firstOf(
        await rpc(caller, "tools/call", { name: `${connectionId}__${tool}`, arguments: input }),
        decodeAppToolCall,
      );

      if (!called) return { isError: true, text: `${tool} gave no answer.` };

      return {
        isError: called.result.isError === true,
        text: called.result.content
          .flatMap((part) => (part.text === undefined ? [] : [part.text]))
          .join("\n"),
      };
    },
  };
}

/** The agent-facing contract (ADR 0038): one handler for every `/api/agent/workflows/:id/*` route. */
const AgentEditorRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const auth = yield* Auth;
    const workflows = yield* Workflows;
    const compTools = yield* CompTools;
    const connections = yield* Connections;

    const gateway = createGateway<McpPrincipal>({
      connections: connections.gatewayConnections,
      fetch: connections.oauth.fetch,
      onError: (error, integration) => {
        Effect.runFork(Effect.logWarning(`workflow editor: gateway ${integration} failed`, error));
      },
    });

    yield* Effect.addFinalizer(() => Effect.promise(() => gateway.close()));

    const tools = makeWorkflowTools({
      comp: (caller) => compTools.forCaller({ ...caller, origin: "workflow" }),
      apps: gatewayAppTools(gateway),
    });

    const handler = auth.protectMcp(
      async (request, principal) => {
        if (principal.agentOrigin !== "workflow-editor")
          return Response.json(
            { message: "Only the workflow agent calls these routes.", code: "forbidden" },
            { status: 403, headers: noStore },
          );

        const url = new URL(request.url);
        const match = AGENT_ROUTE.exec(url.pathname);
        const id = match?.[1] ? segment(match[1]) : null;
        const rest = match?.[2] ?? "";

        if (!id) return agentFailure(new NotFound({ message: "Workflow not found" }));

        // The editor signs each token for its chat's one workflow (spec 6); a token without that
        // workflow, or for another one, reaches nothing.
        if (principal.record?.kind !== "workflow" || principal.record.id !== id)
          return agentFailure(new Forbidden({ message: "This chat is about another workflow." }));

        const who: WorkflowActor = {
          userId: principal.userId,
          activeWorkspaceId: principal.workspaceId,
        };

        const caller: ToolCaller = { userId: principal.userId, workspaceId: principal.workspaceId };
        const method = request.method;

        if (method === "GET" && rest === "")
          return answer(workflows.get(who, id), (detail) => ({
            id: detail.id,
            name: detail.name,
            description: detail.description,
            status: detail.status,
            system: detail.system,
            presetKey: detail.presetKey,
            canEdit: detail.canEdit,
            activeRevision: detail.activeRevision,
            draftDiffers: detail.draftDiffers,
            draftVersion: detail.draftVersion,
            draftRevision: detail.draftRevision,
            definition: detail.definition,
            problems: detail.problems,
          }));

        const step = /^\/steps\/([^/]+)$/.exec(rest);

        const stepKey = step?.[1] ? segment(step[1]) : null;

        if (method === "GET" && stepKey)
          return answer(workflows.stepCode(who, id, stepKey), (found) => found);

        if (method === "POST" && rest === "/draft") {
          const ops = decodeDraftOps(await bodyOf(request));

          if (!ops) return invalid("Send { ops: DraftOp[] } with 1 to 50 operations.");

          return answer(workflows.editDraft(who, id, ops), (edit) => ({
            ok: true,
            problems: edit.problems,
            txid: edit.txid,
          }));
        }

        if (method === "POST" && rest === "/draft/undo")
          return answer(workflows.undoDraft(who, id), (undone) => ({
            ok: true,
            txid: undone.txid,
          }));

        if (method === "GET" && (rest === "/tools" || rest === "/sdk-types")) {
          // Reading the tools needs the right to read the workflow.
          const allowed = await Effect.runPromise(Effect.result(workflows.access(who, id)));

          if (Result.isFailure(allowed)) return agentFailure(allowed.failure);

          return rest === "/tools"
            ? ok({ tools: await tools.list(caller) })
            : ok({ dts: tools.sdkTypes(caller) });
        }

        if (method === "POST" && rest === "/try-tool") {
          const body = Option.getOrNull(decodeTryTool(await bodyOf(request)));

          if (!body) return invalid("Send { tool, connectionId?, input }.");

          const allowed = await Effect.runPromise(Effect.result(workflows.access(who, id)));

          if (Result.isFailure(allowed)) return agentFailure(allowed.failure);

          return ok(
            await tools.tryTool(caller, {
              tool: body.tool,
              connectionId: body.connectionId,
              input: body.input ?? {},
            }),
          );
        }

        if (method === "POST" && rest === "/preview") {
          const body = Option.getOrNull(decodePreview((await bodyOf(request)) ?? {}));

          if (!body) return invalid("Send { input? } with input as an object.");

          return answer(workflows.preview(who, id, body.input), (started) => ({
            runId: started.runId,
          }));
        }

        if (method === "GET" && rest === "/runs/latest")
          return answer(
            workflows.agentRun(
              who,
              id,
              { latest: true, preview: url.searchParams.get("preview") === "1" },
              waitOf(url),
            ),
            (run) => run,
          );

        const run = /^\/runs\/([^/]+)$/.exec(rest);
        const runId = run?.[1] ? segment(run[1]) : null;

        if (method === "GET" && runId)
          return answer(workflows.agentRun(who, id, { runId }, waitOf(url)), (found) => found);

        if (method === "POST" && rest === "/publish") {
          const body = Option.getOrNull(decodeNote(await bodyOf(request)));

          if (!body) return invalid("Send { note, draftVersion }.");

          const reviewed = { draftVersion: body.draftVersion, draftRevision: body.draftRevision };

          return answer(workflows.publish(who, id, body.note, reviewed), (published) => ({
            revision: published.revision,
          }));
        }

        if (method === "POST" && (rest === "/pause" || rest === "/resume"))
          return answer(
            workflows.setStatus(who, id, rest === "/pause" ? "pause" : "resume"),
            () => ({
              status: rest === "/pause" ? "paused" : "active",
            }),
          );

        return agentFailure(new NotFound({ message: "No such workflow route" }));
      },
      // Editor tokens reach only these routes, and these routes only editor tokens.
      { editor: true },
    );

    const route = () => HttpEffect.fromWebHandler(handler);

    for (const [method, path] of [
      ["GET", "/api/agent/workflows/:id"],
      ["GET", "/api/agent/workflows/:id/steps/:key"],
      ["POST", "/api/agent/workflows/:id/draft"],
      ["POST", "/api/agent/workflows/:id/draft/undo"],
      ["GET", "/api/agent/workflows/:id/tools"],
      ["POST", "/api/agent/workflows/:id/try-tool"],
      ["GET", "/api/agent/workflows/:id/sdk-types"],
      ["POST", "/api/agent/workflows/:id/preview"],
      ["GET", "/api/agent/workflows/:id/runs/latest"],
      ["GET", "/api/agent/workflows/:id/runs/:runId"],
      ["POST", "/api/agent/workflows/:id/publish"],
      ["POST", "/api/agent/workflows/:id/pause"],
      ["POST", "/api/agent/workflows/:id/resume"],
    ] as const)
      yield* router.add(method, path, route);
  }),
);

const ProxyFailure = Schema.Union([
  Unauthorized,
  NotFound,
  NoActiveWorkspace,
  Forbidden,
  Invalid,
  AgentUnavailable,
  WorkflowProblems,
]);

const encodeProxyFailure = Schema.encodeSync(ProxyFailure);

function proxyFailure(error: typeof ProxyFailure.Type) {
  const status =
    error instanceof Unauthorized
      ? 401
      : error instanceof NotFound
        ? 404
        : error instanceof Invalid || error instanceof WorkflowProblems
          ? 400
          : error instanceof AgentUnavailable
            ? 502
            : 403;

  return Response.json(encodeProxyFailure(error), {
    status,
    headers: { ...noStore, vary: "Cookie" },
  });
}

const PROXY_PATH = /^\/api\/workflows\/([^/]+)\/agent(\/.*)$/;

/**
 * The browser's `useEveAgent` uses `/api/workflows/<id>/agent` as its base URL (spec 6). The
 * member must be able to read the workflow, and only their own session's routes pass.
 */
const EditorProxyRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const auth = yield* Auth;
    const workflows = yield* Workflows;

    const handler = async (web: Request) => {
      const match = PROXY_PATH.exec(new URL(web.url).pathname);

      const session = await Effect.runPromise(
        auth.session(web.headers).pipe(Effect.orElseSucceed(() => Option.none())),
      );

      if (Option.isNone(session))
        return proxyFailure(new Unauthorized({ message: "Not signed in" }));

      const workflowId = match?.[1] ? segment(match[1]) : null;

      if (!workflowId || !match?.[2])
        return proxyFailure(new NotFound({ message: "Chat not found" }));

      const { user, activeWorkspaceId } = session.value;

      const result = await Effect.runPromise(
        Effect.result(
          workflows.forward(
            { userId: user.id, activeWorkspaceId, name: user.name, email: user.email },
            workflowId,
            match[2],
            web,
          ),
        ),
      );

      return Result.isSuccess(result) ? result.success : proxyFailure(result.failure);
    };

    yield* router.add("*", "/api/workflows/:id/agent/*", () => HttpEffect.fromWebHandler(handler));
  }),
);

export const WorkflowRoutes = Layer.mergeAll(AgentEditorRoutes, EditorProxyRoutes);
