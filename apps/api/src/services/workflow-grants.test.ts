import { describe, expect, test } from "bun:test";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect, Exit, Option } from "effect";
import { makeWorkflows, type WorkflowActor } from "./Workflows.ts";
import { createMemoryWorkflowAdminStore } from "./workflow-admin-store-memory.ts";
import { checkGrants } from "./workflow-grants.ts";

const owner: WorkflowActor = { userId: "u_owner", activeWorkspaceId: "ws_a" };
const ana: WorkflowActor = { userId: "u_ana", activeWorkspaceId: "ws_a" };

const GOOGLE = "cnx_google00000000000000000";
const SLACK = "cnx_slack000000000000000000";
const GRANOLA = "cnx_granola0000000000000000";

function setup() {
  const memory = createMemoryWorkflowAdminStore({
    members: [
      ["ws_a", "u_owner", "owner"],
      ["ws_a", "u_ana", "member"],
    ],
    users: [
      ["u_owner", "Olivia", "olivia@example.com"],
      ["u_ana", "Ana", "ana@example.com"],
    ],
    connections: [
      { workspaceId: "ws_a", id: GOOGLE, key: "google-workspace", userId: null },
      { workspaceId: "ws_a", id: SLACK, key: "slack", userId: null },
      { workspaceId: "ws_a", id: GRANOLA, key: "granola", userId: "u_ana" },
      { workspaceId: "ws_b", id: "cnx_elsewhere00000000000000", key: "slack", userId: null },
    ],
  });

  let ids = 0;

  const workflows = makeWorkflows({
    checks: { resumed: async () => {} },
    store: memory.store,
    engine: {
      startRun: () => Effect.succeed({ runId: "wfr_1", existing: false }),
      cancelRun: () => Effect.succeed({ canceled: false, txid: null }),
    },
    agent: null,
    newId: (kind) => `${kind}_${++ids}`,
    now: () => new Date("2026-12-03T10:00:00Z"),
    sleep: () => Effect.void,
  });

  return { memory, workflows };
}

async function failureOf<A, E extends Error>(effect: Effect.Effect<A, E>) {
  const exit = await Effect.runPromiseExit(effect);

  if (Exit.isSuccess(exit)) return "success";

  return Option.match(Exit.findErrorOption(exit), {
    onNone: () => "defect",
    onSome: (error) => error.name,
  });
}

/** "When a person becomes leaving, post their Google Workspace admin roles in #it." */
async function leaverWorkflow(
  context: ReturnType<typeof setup>,
  tools: readonly { kind: "app"; connectionId: string; access: "read" | "write" }[],
) {
  const id = createId(ID_PREFIXES.workflow);

  await Effect.runPromise(context.workflows.create(ana, { id, name: "Leavers' admin roles" }));
  await Effect.runPromise(
    context.workflows.editDraft(ana, id, [
      {
        op: "add_step",
        node: {
          key: "post",
          name: "Post admin roles",
          kind: "notify",
          tools,
          code: "export default async function () {\n  return {};\n}\n",
        },
        after: ["trigger"],
      },
      {
        op: "set_triggers",
        triggers: [{ type: "event", event: "person.updated", enabled: true }],
      },
    ]),
  );

  return id;
}

describe("app grants at publish (spec 9.1.4)", () => {
  test("a read grant on a workspace connection publishes for any member", async () => {
    const context = setup();

    const id = await leaverWorkflow(context, [
      { kind: "app", connectionId: GOOGLE, access: "read" },
    ]);

    expect(await failureOf(context.workflows.publish(ana, id, "First"))).toBe("success");
  });

  test("a personal connection grant fails to publish", async () => {
    const context = setup();

    const id = await leaverWorkflow(context, [
      { kind: "app", connectionId: GRANOLA, access: "read" },
    ]);

    expect(await failureOf(context.workflows.publish(owner, id, "First"))).toBe("WorkflowProblems");
  });

  test("a slug the migration kept, or another workspace's connection, fails to publish", async () => {
    const context = setup();

    for (const connectionId of ["slack", "cnx_elsewhere00000000000000"]) {
      // oxlint-disable-next-line no-await-in-loop -- one workflow per case.
      const id = await leaverWorkflow(context, [{ kind: "app", connectionId, access: "read" }]);

      // oxlint-disable-next-line no-await-in-loop -- as above.
      expect(await failureOf(context.workflows.publish(owner, id, "First"))).toBe(
        "WorkflowProblems",
      );
    }
  });

  test("a write grant needs an owner or admin to publish", async () => {
    const context = setup();

    const id = await leaverWorkflow(context, [
      { kind: "app", connectionId: GOOGLE, access: "read" },
      { kind: "app", connectionId: SLACK, access: "write" },
    ]);

    expect(await failureOf(context.workflows.publish(ana, id, "First"))).toBe("Forbidden");
    expect(await failureOf(context.workflows.publish(owner, id, "First"))).toBe("success");
  });

  test("checkGrants names the problem's place and the first writing connection", () => {
    const check = checkGrants(
      {
        nodes: [
          {
            key: "post",
            name: "Post",
            label: "",
            kind: "notify",
            inputs: [],
            outputs: [],
            tools: [
              { kind: "comp", tool: "list_people" },
              { kind: "app", connectionId: GRANOLA, access: "read" },
              { kind: "app", connectionId: SLACK, access: "write" },
            ],
            code: null,
            agent: null,
            each: null,
          },
        ],
        edges: [],
        triggers: [],
        manual: { input: [], subject: null, dedupe: false },
      },
      [
        { id: SLACK, key: "slack", userId: null },
        { id: GRANOLA, key: "granola", userId: "u_ana" },
      ],
    );

    expect(check.problems.map((problem) => problem.path)).toEqual(["nodes[0].tools[1]"]);
    expect(check.writes).toBe("slack");
  });
});
