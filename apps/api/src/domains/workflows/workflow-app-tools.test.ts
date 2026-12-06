import { describe, expect, test } from "bun:test";
import type { StepScope } from "@comp/core/auth/agent-token";
import { createMemoryKv } from "@comp/core/kv";
import type { ConnectionRow } from "../connections/connections-store.ts";
import { memoryConnections, TEST_SECRET } from "../connections/testing.ts";
import { createCredentialSealer, sealCredential } from "../connections/credentials.ts";
import { Effect, Layer } from "effect";
import { Kv } from "../../platform/kv.ts";
import { editorAppTools, stepAppTools } from "./workflow-app-tools.ts";
import { StepTool, StepToolSources } from "./workflow-step-tool.ts";

const WS = "ws_1";
const now = new Date("2026-12-01T00:00:00Z");

async function row(
  id: string,
  userId: string | null,
  access: "read" | "write",
): Promise<ConnectionRow> {
  return {
    id,
    workspaceId: WS,
    vendorId: "vnd_google",
    integration: "google-workspace",
    userId,
    key: userId ? "google-workspace" : id === "cnx_two" ? "google-workspace-2" : "google-workspace",
    accountKey: id,
    access,
    status: "active",
    lastError: null,
    credentials: await sealCredential(createCredentialSealer(TEST_SECRET), WS, id, {
      kind: "oauth",
      client: "google-admin",
      tokens: { access_token: `token-of-${id}` },
    }),
    scanIntervalMinutes: null,
    nextScanAt: null,
    lastScanAt: null,
    connectedById: null,
    createdAt: now,
    updatedAt: now,
  };
}

async function setup() {
  const listed: string[] = [];

  const connections = memoryConnections(
    {
      members: [{ workspaceId: WS, userId: "u_ana", role: "member" }],
      connections: [
        await row("cnx_one", null, "read"),
        await row("cnx_two", null, "write"),
        await row("cnx_mine", "u_ana", "write"),
      ],
    },
    {
      googleAdmin: (token) => ({
        listUsers: async () => {
          listed.push(await token());

          return { users: [], nextPageToken: null };
        },
        getUser: async () => null,
        listRoles: async () => [],
        listRoleAssignments: async () => [],
      }),
    },
  );

  return { ...connections, listed };
}

const step = (grants: StepScope["grants"]): StepScope => ({
  runId: "wfr_1",
  nodeKey: "post",
  itemIndex: null,
  attempt: 0,
  preview: false,
  grants,
});

const caller = (grants: StepScope["grants"]) => ({
  userId: "u_publisher",
  workspaceId: WS,
  step: step(grants),
});

describe("workflow apps (spec 9.1.4)", () => {
  test("the editor lists the workspace connections' tools by connection id", async () => {
    const { service, run } = await setup();
    const tools = await run(editorAppTools(service).list({ userId: "u_ana", workspaceId: WS }));

    expect(new Set(tools.map((tool) => tool.connectionId))).toEqual(
      new Set(["cnx_one", "cnx_two"]),
    );
    expect(tools.find((tool) => tool.connectionId === "cnx_two")?.app).toBe("google-workspace-2");
  });

  test("a step opens the granted connection itself; a personal one is not there", async () => {
    const { service, listed, run } = await setup();

    const layer = StepTool.layer.pipe(
      Layer.provide([
        Layer.succeed(Kv, createMemoryKv()),
        Layer.succeed(StepToolSources, {
          compTools: () => [],
          apps: stepAppTools(service),
          runLive: () => Effect.succeed(true),
        }),
      ]),
    );

    const tools = Effect.runSync(
      Effect.gen(function* () {
        return yield* StepTool;
      }).pipe(Effect.provide(layer)),
    );

    const stepTool = (...args: Parameters<typeof tools.handle>) => run(tools.handle(...args));

    const answer = await stepTool(
      caller([{ kind: "app", connectionId: "cnx_two", access: "read" }]),
      { tool: "list_users", connectionId: "cnx_two", input: {}, seq: 1 },
    );

    expect(answer).toMatchObject({ ok: true, output: { users: [] } });
    // The connection's own token, not one of the publisher's.
    expect(listed).toEqual(["token-of-cnx_two"]);

    const personal = await stepTool(
      caller([{ kind: "app", connectionId: "cnx_mine", access: "read" }]),
      { tool: "list_users", connectionId: "cnx_mine", input: {}, seq: 2 },
    );

    expect(personal).toMatchObject({ ok: false, code: "unavailable" });
    expect(JSON.stringify(personal)).not.toContain("token-of");
  });
});
