import { SessionUser } from "@comp/core/api";
import { createMemoryKv } from "@comp/core/kv";
import type { LocalTool } from "@comp/integrations/gateway";
import { presetByKey } from "@comp/workflows/presets";
import { afterAll, describe, expect, test } from "bun:test";
import { Effect, Layer, Option, Schema } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { Auth, type McpPrincipal, type SessionInfo } from "../services/Auth.ts";
import { Connections, makeConnections } from "../services/Connections.ts";
import { CompTools } from "../services/comp-tools.ts";
import { makeWorkflows, Workflows } from "../services/Workflows.ts";
import { createMemoryWorkflowAdminStore } from "../services/workflow-admin-store-memory.ts";
import type { WorkflowEditorAgent } from "../services/workflow-editor-agent.ts";
import { WorkflowRoutes } from "./workflow-routes.ts";

const sdkTypesOf = Schema.decodeUnknownSync(Schema.Struct({ dts: Schema.String }));

const research = presetByKey("research-company");

if (!research) throw new Error("research-company preset is missing");

const ana = new SessionUser({
  id: "u_ana",
  name: "Ana",
  email: "ana@example.com",
  emailVerified: true,
  image: null,
});

const sessions = new Map<string, SessionInfo>([
  ["session=ana", { user: ana, activeWorkspaceId: "ws_a" }],
]);

// The agent's token is a header here; the real check is in Auth (connections.test.ts).
const FakeAuth = Layer.succeed(
  Auth,
  Auth.of({
    setMailConnection: async () => {},
    googleTokens: async () => {
      throw new Error("Unexpected mail access");
    },
    handler: async () => new Response(null, { status: 404 }),
    session: (headers) =>
      Effect.succeed(Option.fromNullishOr(sessions.get(headers.get("cookie") ?? ""))),
    protectMcp: (handler) => async (request) => {
      const principal = request.headers.get("x-test-principal");

      if (!principal) return Response.json({ error: "invalid_token" }, { status: 401 });

      const parsed: McpPrincipal = JSON.parse(principal);

      return handler(request, parsed);
    },
    desktopStart: () => Effect.succeed(new Response(null, { status: 404 })),
    desktopFinish: () => Effect.succeed(new Response(null, { status: 404 })),
  }),
);

const memory = createMemoryWorkflowAdminStore({
  members: [
    ["ws_a", "u_ana", "member"],
    ["ws_a", "u_owner", "owner"],
  ],
  users: [["u_ana", "Ana", "ana@example.com"]],
});

memory.putWorkflow({
  id: "wfk_system",
  workspaceId: "ws_a",
  ownerKind: "system",
  presetKey: "research-company",
  presetVersion: research.version,
  customizedAt: null,
  name: research.name,
  description: "",
  status: "active",
  draftDefinition: JSON.parse(JSON.stringify(research.definition)),
  draftRevision: 1,
  activeVersionId: null,
  suspendedReason: null,
  createdBy: null,
});

memory.putWorkflow({
  id: "wfk_mine",
  workspaceId: "ws_a",
  ownerKind: "workspace",
  presetKey: null,
  presetVersion: null,
  customizedAt: null,
  name: "Mine",
  description: "",
  status: "draft",
  draftDefinition: null,
  draftRevision: 1,
  activeVersionId: null,
  suspendedReason: null,
  createdBy: "u_ana",
});

const forwarded: { path: string; workflowId: string }[] = [];

const agent: WorkflowEditorAgent = {
  startSession: async () => "ses_ana",
  readEvents: async () => ({ events: [], streamIndex: 0 }),
  forward: async (caller, path) => {
    forwarded.push({ path, workflowId: caller.workflowId });

    return new Response("streamed", { headers: { "content-type": "application/x-ndjson" } });
  },
};

/** Two CRM tools: a read and a write. */
const compTool = (name: string, readOnly: boolean): LocalTool => ({
  tool: {
    name: `comp__${name}`,
    description: `${name} tool`,
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    annotations: { readOnlyHint: readOnly },
  },
  call: async (args) => ({ content: [{ type: "text", text: JSON.stringify({ name, args }) }] }),
});

const FakeConnections = Layer.succeed(
  Connections,
  makeConnections({
    store: {
      isMember: async () => false,
      list: async () => [],
      save: async () => {},
      setAccess: async () => ({ result: null, txid: 1 }),
      setCredentials: async () => {},
      remove: async () => ({ result: false, txid: 1 }),
      customConnectors: async () => [],
      addCustom: async () => ({ result: false, txid: 1 }),
      removeCustom: async () => ({ result: false, txid: 1 }),
    },
    kv: createMemoryKv(),
    cipher: { seal: async (data) => data, open: async (data) => data },
    oauth: { clientName: "CRM", redirectUrl: "http://api.test/api/connections/callback" },
    page: new URL("http://web.test/connections"),
    now: () => new Date(),
    state: () => "state",
    logo: async () => null,
    checkServer: async () => false,
  }),
);

const app = HttpRouter.toWebHandler(
  WorkflowRoutes.pipe(
    Layer.provide([
      FakeAuth,
      FakeConnections,
      Layer.succeed(CompTools, {
        forCaller: () => [
          compTool("get_company", true),
          compTool("update_company", false),
          compTool("start_workflow", false),
        ],
        contextFor: async () => null,
      }),
      Layer.succeed(
        Workflows,
        makeWorkflows({
          store: memory.store,
          engine: {
            startRun: () => Effect.succeed({ runId: "wfr_preview", existing: false }),
            cancelRun: () => Effect.succeed({ canceled: false, txid: null }),
          },
          agent,
          newId: (kind) => `${kind}_${crypto.randomUUID()}`,
          now: () => new Date(),
          sleep: () => Effect.void,
        }),
      ),
      HttpServer.layerServices,
    ]),
  ),
  { disableLogger: true },
);

afterAll(() => app.dispose());

/**
 * The workflows agent's principal. Its token names the workflow of the path unless the test gives
 * a record, or `null` for a token that names none.
 */
const editor = (
  userId: string,
  record?: { kind: string; id: string } | null,
): McpPrincipal & { readonly bound: boolean } => ({
  userId,
  workspaceId: "ws_a",
  agentOrigin: "workflow-editor",
  record: record ?? null,
  bound: record === undefined,
});

const AGENT_PATH = /^\/api\/agent\/workflows\/([^/?]+)/;

const call = <B>(
  method: string,
  path: string,
  principal: (McpPrincipal & { readonly bound?: boolean }) | null,
  body?: B,
) => {
  const headers = new Headers({ "content-type": "application/json" });

  if (principal) {
    const { bound, ...rest } = principal;
    const id = AGENT_PATH.exec(path)?.[1];
    const signed = bound && id ? { ...rest, record: { kind: "workflow", id } } : rest;

    headers.set("x-test-principal", JSON.stringify(signed));
  }

  return app.handler(
    new Request(`http://api.test${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
};

const proxy = (path: string, cookie?: string) =>
  app.handler(
    new Request(`http://api.test${path}`, {
      method: "POST",
      headers: cookie ? { cookie } : {},
      body: "{}",
    }),
  );

describe("agent routes", () => {
  test("only the workflow agent's token reaches them", async () => {
    expect((await call("GET", "/api/agent/workflows/wfk_mine", null)).status).toBe(401);

    const chat = await call("GET", "/api/agent/workflows/wfk_mine", {
      userId: "u_ana",
      workspaceId: "ws_a",
      agentOrigin: "chat",
    });

    expect(chat.status).toBe(403);
    expect(await chat.json()).toMatchObject({ code: "forbidden" });

    const other = await call(
      "GET",
      "/api/agent/workflows/wfk_mine",
      editor("u_ana", { kind: "workflow", id: "wfk_system" }),
    );

    expect(other.status).toBe(403);
    expect(await other.json()).toMatchObject({ code: "forbidden" });

    // A token that names no workflow reaches none.
    const unbound = await call("GET", "/api/agent/workflows/wfk_mine", editor("u_ana", null));

    expect(unbound.status).toBe(403);

    const contact = await call(
      "GET",
      "/api/agent/workflows/wfk_mine",
      editor("u_ana", { kind: "contact", id: "wfk_mine" }),
    );

    expect(contact.status).toBe(403);
    expect(
      (
        await call(
          "GET",
          "/api/agent/workflows/wfk_mine",
          editor("u_ana", { kind: "workflow", id: "wfk_mine" }),
        )
      ).status,
    ).toBe(200);
  });

  test("get answers the graph without code and the caller's rights", async () => {
    const response = await call("GET", "/api/agent/workflows/wfk_system", editor("u_ana"));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      id: "wfk_system",
      system: true,
      canEdit: false,
      presetKey: "research-company",
    });
    expect(JSON.stringify(body)).not.toContain("export default");

    const step = await call("GET", "/api/agent/workflows/wfk_system/steps/load", editor("u_ana"));

    expect(await step.json()).toMatchObject({
      key: "load",
      code: expect.stringContaining("export default"),
      node: { key: "load", hasCode: true },
    });
    expect((await call("GET", "/api/agent/workflows/wfk_none", editor("u_ana"))).status).toBe(404);
  });

  test("draft ops save with an undo checkpoint; a member cannot edit a system workflow", async () => {
    const add = await call("POST", "/api/agent/workflows/wfk_mine/draft", editor("u_ana"), {
      ops: [
        {
          op: "add_step",
          node: {
            key: "load",
            name: "Load",
            kind: "read",
            code: "export default async () => ({})",
          },
          after: ["trigger"],
        },
      ],
    });

    expect(add.status).toBe(200);

    expect(await add.json()).toMatchObject({
      ok: true,
      txid: expect.any(Number),
      problems: expect.arrayContaining([expect.objectContaining({ path: "triggers" })]),
    });

    const undo = await call("POST", "/api/agent/workflows/wfk_mine/draft/undo", editor("u_ana"));

    expect(await undo.json()).toMatchObject({ ok: true });

    const refused = await call("POST", "/api/agent/workflows/wfk_system/draft", editor("u_ana"), {
      ops: [{ op: "rename", name: "Mine now" }],
    });

    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "forbidden" });

    const bad = await call("POST", "/api/agent/workflows/wfk_mine/draft", editor("u_ana"), {
      ops: "x",
    });

    expect(bad.status).toBe(400);

    const broken = await call("POST", "/api/agent/workflows/wfk_mine/draft", editor("u_ana"), {
      ops: [{ op: "remove_step", key: "ghost" }],
    });

    expect(broken.status).toBe(400);
    expect(await broken.json()).toMatchObject({ code: "invalid", problems: [{ path: "ops[0]" }] });
  });

  test("publish answers the problems to fix first", async () => {
    const response = await call("POST", "/api/agent/workflows/wfk_mine/publish", editor("u_ana"), {
      note: "First",
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: "invalid",
      problems: expect.arrayContaining([expect.objectContaining({ path: "nodes" })]),
    });
  });

  test("tools lists the CRM tools a step may use, and try-tool runs only reads", async () => {
    const listed = await call("GET", "/api/agent/workflows/wfk_mine/tools", editor("u_ana"));

    expect(await listed.json()).toEqual({
      tools: [
        expect.objectContaining({ name: "get_company", readOnly: true, kind: "comp" }),
        expect.objectContaining({ name: "update_company", readOnly: false, kind: "comp" }),
      ],
    });

    const read = await call("POST", "/api/agent/workflows/wfk_mine/try-tool", editor("u_ana"), {
      tool: "get_company",
      input: { id: "com_1" },
    });

    expect(await read.json()).toEqual({
      ok: true,
      output: { name: "get_company", args: { id: "com_1" } },
    });

    const write = await call("POST", "/api/agent/workflows/wfk_mine/try-tool", editor("u_ana"), {
      tool: "update_company",
      input: { id: "com_1" },
    });

    expect(await write.json()).toMatchObject({ ok: false, code: "approval_required" });

    const sdk = await call("GET", "/api/agent/workflows/wfk_mine/sdk-types", editor("u_ana"));
    const { dts } = sdkTypesOf(await sdk.json());

    expect(dts).toContain("get_company");
    expect(dts).not.toContain("start_workflow");
  });

  test("preview starts a run; pause needs a published workflow", async () => {
    const preview = await call(
      "POST",
      "/api/agent/workflows/wfk_mine/preview",
      editor("u_ana"),
      {},
    );

    expect(await preview.json()).toEqual({ runId: "wfr_preview" });

    const pause = await call("POST", "/api/agent/workflows/wfk_mine/pause", editor("u_ana"));

    expect(pause.status).toBe(400);
  });
});

describe("editor chat proxy", () => {
  test("forwards the member's own session with the workflow id", async () => {
    expect((await proxy("/api/workflows/wfk_mine/agent/eve/v1/session/ses_ana")).status).toBe(401);

    // No session yet: nothing to forward.
    expect(
      (await proxy("/api/workflows/wfk_mine/agent/eve/v1/session/ses_ana", "session=ana")).status,
    ).toBe(404);

    await memory.store.saveChatSession({
      id: "wch_1",
      workspaceId: "ws_a",
      workflowId: "wfk_mine",
      userId: "u_ana",
      sessionId: "ses_ana",
    });

    const response = await proxy(
      "/api/workflows/wfk_mine/agent/eve/v1/session/ses_ana",
      "session=ana",
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("streamed");
    expect(forwarded).toEqual([{ path: "/eve/v1/session/ses_ana", workflowId: "wfk_mine" }]);
    expect(
      (await proxy("/api/workflows/wfk_mine/agent/eve/v1/session", "session=ana")).status,
    ).toBe(404);
    expect(
      (await proxy("/api/workflows/wfk_none/agent/eve/v1/session/ses_ana", "session=ana")).status,
    ).toBe(404);
  });
});
