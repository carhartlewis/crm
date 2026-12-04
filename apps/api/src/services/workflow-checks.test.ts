import { describe, expect, test } from "bun:test";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { type CheckId, checkPresetKey } from "@comp/workflows/checks";
import { Effect, Exit, Option } from "effect";
import { presetByKey } from "./system-presets.ts";
import type { StartRunInput } from "./workflow-engine.ts";
import { makeWorkflows, type WorkflowActor } from "./Workflows.ts";
import type { AdminWorkflow } from "./workflow-admin-store.ts";
import { createMemoryWorkflowAdminStore } from "./workflow-admin-store-memory.ts";

/**
 * Who may change a system check (ADR 0057, spec 10.5): members see it; owners and admins add
 * steps after the built-in step, publish, pause and resume it; nobody edits, moves or deletes
 * the built-in step, changes its triggers, manual input or name, runs it by hand or archives it.
 */

const owner: WorkflowActor = { userId: "u_owner", activeWorkspaceId: "ws_a" };
const ana: WorkflowActor = { userId: "u_ana", activeWorkspaceId: "ws_a" };

const slack = {
  key: "post",
  name: "Post to Slack",
  kind: "notify",
  inputs: [{ name: "summary", description: "What the check wrote" }],
  code: "export default async ({ inputs }) => ({ posted: inputs.summary })",
};

function setup(check: CheckId = "signals") {
  const memory = createMemoryWorkflowAdminStore({
    members: [
      ["ws_a", "u_owner", "owner"],
      ["ws_a", "u_ana", "member"],
    ],
    users: [
      ["u_owner", "Olivia", "olivia@example.com"],
      ["u_ana", "Ana", "ana@example.com"],
    ],
  });

  const preset = presetByKey(checkPresetKey(check));

  if (!preset) throw new Error("no check preset");

  const runs: StartRunInput[] = [];
  const resumed: string[] = [];
  let ids = 0;

  const workflows = makeWorkflows({
    checks: {
      resumed: async (workspaceId, id) => {
        resumed.push(`${workspaceId}:${id}`);
      },
    },
    store: memory.store,
    engine: {
      startRun: (input) => {
        runs.push(input);

        return Effect.succeed({ runId: `wfr_${runs.length}`, existing: false });
      },
      cancelRun: () => Effect.succeed({ canceled: false, txid: null }),
    },
    agent: null,
    newId: (kind) => `${kind}_${++ids}`,
    now: () => new Date("2026-12-03T12:00:00Z"),
    sleep: () => Effect.void,
  });

  const definition = JSON.parse(JSON.stringify(preset.definition));

  memory.putWorkflow({
    id: "wfk_check",
    workspaceId: "ws_a",
    ownerKind: "system",
    presetKey: preset.key,
    presetVersion: preset.version,
    customizedAt: null,
    name: preset.name,
    description: preset.description,
    status: "active",
    draftDefinition: definition,
    draftRevision: 1,
    activeVersionId: "wfv_check",
    suspendedReason: null,
    createdBy: null,
  } satisfies AdminWorkflow);
  memory.putVersion({
    id: "wfv_check",
    workflowId: "wfk_check",
    revision: 1,
    definition,
    source: "preset",
    publishedBy: null,
    note: "Preset version",
    createdAt: new Date("2026-12-03T11:00:00Z"),
  });

  return { memory, workflows, runs, resumed, preset };
}

/** The typed failure: its name and, for problems, whether they were locked. */
async function refusal<A, E extends Error>(effect: Effect.Effect<A, E>) {
  const exit = await Effect.runPromiseExit(effect);

  if (Exit.isSuccess(exit)) return { name: "success", locked: false };

  return Option.match(Exit.findErrorOption(exit), {
    onNone: () => ({ name: "defect", locked: false }),
    onSome: (error) => ({ name: error.name, locked: "locked" in error && error.locked === true }),
  });
}

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

describe("a system check's rights (ADR 0057)", () => {
  test("members see a check and its built-in step but cannot change, pause or publish it", async () => {
    const { workflows } = setup();
    const detail = await run(workflows.get(ana, "wfk_check"));

    expect(detail).toMatchObject({ system: true, canEdit: false, presetKey: "check:signals" });
    expect(detail.definition.nodes[0]).toMatchObject({
      key: "check",
      kind: "builtin",
      builtin: { action: "hub:signals" },
      hasCode: false,
    });
    expect(detail.problems).toEqual([]);

    const refusals = await Promise.all([
      refusal(
        workflows.editDraft(ana, "wfk_check", [{ op: "add_step", node: slack, after: ["check"] }]),
      ),
      refusal(workflows.setStatus(ana, "wfk_check", "pause")),
      refusal(workflows.publish(ana, "wfk_check", "Post to Slack")),
      refusal(workflows.reset(ana, "wfk_check")),
      refusal(workflows.preview(ana, "wfk_check")),
    ]);

    expect(refusals.map((entry) => entry.name)).toEqual(Array(5).fill("Forbidden"));
  });

  test("an owner adds a Slack step after the built-in step and publishes it", async () => {
    const { workflows, memory } = setup();

    const edited = await run(
      workflows.editDraft(owner, "wfk_check", [{ op: "add_step", node: slack, after: ["check"] }]),
    );

    expect(edited.problems).toEqual([]);
    expect(
      await refusal(workflows.publish(owner, "wfk_check", "Post the summary to Slack")),
    ).toEqual({ name: "success", locked: false });
    expect(memory.workflows.get("wfk_check")?.customizedAt).not.toBeNull();
  });

  test("nobody edits, removes or moves the built-in step", async () => {
    const { workflows } = setup();

    const removed = await refusal(
      workflows.editDraft(owner, "wfk_check", [{ op: "remove_step", key: "check" }]),
    );

    expect(removed).toEqual({ name: "WorkflowProblems", locked: true });

    const patches: { readonly [key: string]: string }[] = [
      { name: "Mine" },
      { label: "Mine" },
      { kind: "process" },
    ];

    for (const patch of patches)
      expect(
        // oxlint-disable-next-line no-await-in-loop -- one refusal after another.
        await refusal(
          workflows.editDraft(owner, "wfk_check", [{ op: "update_step", key: "check", patch }]),
        ),
      ).toMatchObject({ name: "WorkflowProblems" });

    const renamed = await refusal(
      workflows.editDraft(owner, "wfk_check", [
        { op: "update_step", key: "check", patch: { name: "Mine" } },
      ]),
    );

    expect(renamed.locked).toBe(true);

    // A step put before it, or started by the trigger beside it.
    const moved = await refusal(
      workflows.editDraft(owner, "wfk_check", [
        { op: "add_step", node: slack, after: ["trigger"] },
        {
          op: "set_edges",
          edges: [
            { from: "trigger", to: "post" },
            { from: "post", to: "check" },
          ],
        },
      ]),
    );

    expect(moved.name).toBe("WorkflowProblems");

    const beside = await refusal(
      workflows.editDraft(owner, "wfk_check", [
        { op: "add_step", node: slack, after: ["trigger"] },
      ]),
    );

    expect(beside.name).toBe("WorkflowProblems");
  });

  test("nobody changes its triggers, manual input or name", async () => {
    const { workflows } = setup();

    const lockedEdits = [
      [{ op: "set_triggers" as const, triggers: [] }],
      [
        {
          op: "set_manual" as const,
          manual: { input: [], subject: null, dedupe: false },
        },
      ],
      [{ op: "rename" as const, name: "My signals" }],
    ];

    const refusals = await Promise.all(
      lockedEdits.map((ops) => refusal(workflows.editDraft(owner, "wfk_check", ops))),
    );

    for (const refused of refusals)
      expect(refused).toEqual({ name: "WorkflowProblems", locked: true });

    expect(await refusal(workflows.update(owner, "wfk_check", { name: "My signals" }))).toEqual({
      name: "WorkflowProblems",
      locked: true,
    });
  });

  test("nobody runs it by hand or archives it", async () => {
    const { workflows, runs } = setup();

    expect((await refusal(workflows.run(owner, "wfk_check", { requestKey: "r1" }))).name).toBe(
      "Invalid",
    );
    expect(runs).toEqual([]);
    expect(await refusal(workflows.setStatus(owner, "wfk_check", "archive"))).toEqual({
      name: "WorkflowProblems",
      locked: true,
    });
  });

  test("pause holds the listener's deliveries in the same write; resume lets them go and reconciles", async () => {
    const { workflows, memory, resumed } = setup();

    await run(workflows.setStatus(owner, "wfk_check", "pause"));

    expect(memory.workflows.get("wfk_check")?.status).toBe("paused");
    expect(memory.holds).toEqual([{ workspaceId: "ws_a", listener: "signals", hold: true }]);
    expect(resumed).toEqual([]);

    await run(workflows.setStatus(owner, "wfk_check", "resume"));

    expect(memory.workflows.get("wfk_check")?.status).toBe("active");
    expect(memory.holds.at(-1)).toEqual({ workspaceId: "ws_a", listener: "signals", hold: false });
    expect(resumed).toEqual(["ws_a:signals"]);
  });

  test("the scan check pauses without deliveries", async () => {
    const { workflows, memory, resumed } = setup("vendor-scans");

    await run(workflows.setStatus(owner, "wfk_check", "pause"));
    await run(workflows.setStatus(owner, "wfk_check", "resume"));

    expect(memory.holds).toEqual([]);
    expect(resumed).toEqual(["ws_a:vendor-scans"]);
  });

  test("Reset to default removes the added steps and keeps the check paused", async () => {
    const { workflows, memory, preset } = setup();

    await run(
      workflows.editDraft(owner, "wfk_check", [{ op: "add_step", node: slack, after: ["check"] }]),
    );
    await run(workflows.publish(owner, "wfk_check", "Post the summary to Slack"));
    await run(workflows.setStatus(owner, "wfk_check", "pause"));
    await run(workflows.reset(owner, "wfk_check"));

    const workflow = memory.workflows.get("wfk_check");

    expect(workflow?.status).toBe("paused");
    expect(workflow?.customizedAt).toBeNull();
    expect(workflow?.draftDefinition).toEqual(JSON.parse(JSON.stringify(preset.definition)));
  });

  test("a workflow that is not a check cannot have a built-in step", async () => {
    const { workflows, preset } = setup();
    const id = createId(ID_PREFIXES.workflow);

    await run(workflows.create(ana, { id, name: "Mine" }));

    const [builtin] = preset.definition.nodes;

    expect(
      await refusal(
        workflows.editDraft(ana, id, [
          { op: "add_step", node: JSON.parse(JSON.stringify(builtin)), after: ["trigger"] },
        ]),
      ),
    ).toEqual({ name: "WorkflowProblems", locked: true });
  });
});
