import { describe, expect, test } from "bun:test";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { retiredPresetByKey } from "@comp/workflows/presets";
import { Effect, Exit, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";
import type { EditorAgentService } from "./drafts/editor-agent-adapter.ts";
import type { StartRunInput } from "./engine/types.ts";
import { WorkflowRunRefused } from "./engine/workflow-engine.ts";
import { fakeEngine, workflowsFor } from "./testing.ts";
import { MAX_WAIT_SECONDS, type WorkflowActor } from "./workflows.ts";
import type { AdminWorkflow } from "./workflow-admin-store.ts";
import { createMemoryWorkflowAdminStore } from "./workflow-admin-store-memory.ts";
import type { EditorCaller } from "./workflow-editor-agent.ts";

const owner: WorkflowActor = { userId: "u_owner", activeWorkspaceId: "ws_a" };
const ana: WorkflowActor = { userId: "u_ana", activeWorkspaceId: "ws_a" };
const outsider: WorkflowActor = { userId: "u_out", activeWorkspaceId: "ws_a" };

const research = retiredPresetByKey("research-company");

if (!research) throw new Error("research-company preset is missing");

const step = {
  key: "load",
  name: "Load the company",
  kind: "read",
  outputs: [{ name: "company", description: "The company." }],
  tools: [{ kind: "comp", tool: "get_company" }],
  code: "export default async function () {\n  return { company: null };\n}\n",
};

function setup(options: { refuse?: WorkflowRunRefused["reason"] } = {}) {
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

  const runs: StartRunInput[] = [];
  const presetRuns: (Omit<StartRunInput, "workflowId"> & { readonly presetKey: string })[] = [];
  const canceled: string[] = [];
  const sessions: { caller: EditorCaller; message: string | null }[] = [];
  const forwarded: string[] = [];
  const ended = new Set<string>();
  const clock = Date.parse("2026-11-28T12:00:00Z");

  const agent: EditorAgentService = {
    startSession: (caller, message) =>
      Effect.sync(() => {
        sessions.push({ caller, message });

        return `ses_${sessions.length}`;
      }),
    readEvents: (_caller, sessionId) =>
      Effect.succeed({
        events: [{ type: "message" }],
        streamIndex: 1,
        ended: ended.has(sessionId),
      }),
    forward: (_caller, path) =>
      Effect.sync(() => {
        forwarded.push(path);

        return new Response("ok");
      }),
  };

  const { workflows, runtime } = workflowsFor(memory.store, {
    agent,
    engine: fakeEngine({
      startRun: (input) => {
        runs.push(input);

        return options.refuse
          ? Effect.fail(new WorkflowRunRefused({ reason: options.refuse, message: "No." }))
          : Effect.succeed({ runId: `wfr_${runs.length}`, existing: false });
      },
      startPresetRun: (input) => {
        presetRuns.push(input);

        return options.refuse
          ? Effect.fail(new WorkflowRunRefused({ reason: options.refuse, message: "No." }))
          : Effect.succeed({ runId: "wfr_fill", existing: presetRuns.length > 1 });
      },
      cancelRun: (runId) => {
        canceled.push(runId);

        return Effect.succeed({ canceled: true, txid: 42 });
      },
    }),
  });

  memory.putWorkflow({
    id: "wfk_system",
    workspaceId: "ws_a",
    ownerKind: "system",
    presetKey: "research-company",
    presetVersion: research?.version ?? 1,
    customizedAt: null,
    name: research?.name ?? "",
    description: "",
    status: "active",
    draftDefinition: JSON.parse(JSON.stringify(research?.definition)),
    draftRevision: 1,
    activeVersionId: "wfv_preset",
    suspendedReason: null,
    createdBy: null,
  } satisfies AdminWorkflow);
  memory.putVersion({
    id: "wfv_preset",
    workflowId: "wfk_system",
    revision: 1,
    definition: JSON.parse(JSON.stringify(research?.definition)),
    source: "preset",
    publishedBy: null,
    note: "Preset version 1",
    createdAt: new Date(clock),
  });

  return {
    memory,
    workflows,
    runs,
    presetRuns,
    canceled,
    sessions,
    forwarded,
    ended,
    /** Runs a call that waits, moving the test clock on by `ms` while it waits. */
    waiting: <A, E>(effect: Effect.Effect<A, E>, ms: number) =>
      runtime.runPromise(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(effect);

          yield* TestClock.adjust(ms);

          return yield* Fiber.join(fiber);
        }),
      ),
  };
}

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

/** The typed failure's class name, or "success". */
async function failureOf<A, E extends Error>(effect: Effect.Effect<A, E>) {
  const exit = await Effect.runPromiseExit(effect);

  if (Exit.isSuccess(exit)) return "success";

  return Option.match(Exit.findErrorOption(exit), {
    onNone: () => "defect",
    onSome: (error) => error.name,
  });
}

/** A workspace workflow with one step that can publish. */
async function workspaceWorkflow(context: ReturnType<typeof setup>, by = ana) {
  const id = createId(ID_PREFIXES.workflow);

  await run(context.workflows.create(by, { id, name: "Welcome companies" }));
  await run(
    context.workflows.editDraft(by, id, [
      { op: "add_step", node: step, after: ["trigger"] },
      {
        op: "set_triggers",
        triggers: [{ type: "event", event: "company.created", enabled: true }],
      },
    ]),
  );

  return id;
}

describe("rights", () => {
  test("a member reads a system workflow but cannot change it; an owner can", async () => {
    const context = setup();
    const { workflows } = context;
    const read = await run(workflows.get(ana, "wfk_system"));

    expect(read).toMatchObject({
      system: true,
      canEdit: false,
      draftDiffers: false,
      activeRevision: 1,
    });
    expect(JSON.stringify(read.definition)).not.toContain("export default");

    const refusals = await Promise.all([
      failureOf(workflows.update(ana, "wfk_system", { name: "Mine" })),
      failureOf(workflows.publish(ana, "wfk_system", "")),
      failureOf(workflows.setStatus(ana, "wfk_system", "pause")),
      failureOf(workflows.reset(ana, "wfk_system")),
      failureOf(workflows.preview(ana, "wfk_system")),
      failureOf(workflows.editDraft(ana, "wfk_system", [{ op: "rename", name: "x" }])),
    ]);

    expect(new Set(refusals)).toEqual(new Set(["Forbidden"]));

    expect((await run(workflows.get(owner, "wfk_system"))).canEdit).toBe(true);
    expect(await failureOf(workflows.setStatus(owner, "wfk_system", "pause"))).toBe("success");
  });

  test("any member changes a workspace workflow and starts manual runs of a system one", async () => {
    const context = setup();
    const id = await workspaceWorkflow(context, owner);

    expect(await failureOf(context.workflows.update(ana, id, { name: "Renamed" }))).toBe("success");
    expect(await failureOf(context.workflows.run(ana, "wfk_system", { requestKey: "p1" }))).toBe(
      "success",
    );
    expect(context.runs[0]).toMatchObject({
      workflowId: "wfk_system",
      kind: "manual",
      requestKey: "run:u_ana:p1",
      startedBy: "u_ana",
    });
  });

  test("someone outside the workspace sees nothing, and another workspace's ids are not found", async () => {
    const context = setup();

    expect(await failureOf(context.workflows.get(outsider, "wfk_system"))).toBe(
      "NoActiveWorkspace",
    );
    expect(
      await failureOf(context.workflows.get({ ...owner, activeWorkspaceId: null }, "wfk_system")),
    ).toBe("NoActiveWorkspace");
    expect(await failureOf(context.workflows.get(owner, "wfk_other"))).toBe("NotFound");
  });
});

describe("create", () => {
  test("makes an empty draft and starts the creator's chat with the request", async () => {
    const context = setup();
    const id = createId(ID_PREFIXES.workflow);

    await run(context.workflows.create(ana, { id, message: "Post new deals in Slack" }));

    expect(context.memory.workflows.get(id)).toMatchObject({
      name: "Untitled workflow",
      status: "draft",
      ownerKind: "workspace",
      createdBy: "u_ana",
    });
    expect(context.sessions).toEqual([
      {
        caller: {
          id: "u_ana",
          name: "Ana",
          email: "ana@example.com",
          workspaceId: "ws_a",
          workflowId: id,
        },
        message: "Post new deals in Slack",
      },
    ]);

    // A retry finds the draft and its chat: one session.
    await run(context.workflows.create(ana, { id, message: "Post new deals in Slack" }));

    expect(context.sessions).toHaveLength(1);
    expect(await failureOf(context.workflows.create(owner, { id }))).toBe("Invalid");
    expect(await failureOf(context.workflows.create(ana, { id: "not-an-id" }))).toBe("Invalid");
  });
});

describe("draft", () => {
  test("each edit saves a checkpoint, and undo puts the draft back", async () => {
    const context = setup();
    const id = await workspaceWorkflow(context);

    const edit = await run(
      context.workflows.editDraft(ana, id, [
        { op: "update_step", key: "load", patch: { name: "Read it" } },
      ]),
    );

    expect(edit.problems).toEqual([]);
    expect((await run(context.workflows.get(ana, id))).definition.nodes[0]?.name).toBe("Read it");

    await run(context.workflows.undoDraft(ana, id));

    expect((await run(context.workflows.get(ana, id))).definition.nodes[0]?.name).toBe(
      "Load the company",
    );

    await run(context.workflows.undoDraft(ana, id));

    expect(await failureOf(context.workflows.undoDraft(ana, id))).toBe("Invalid");
  });

  test("an archived workflow's draft is not changed, by an edit or an undo", async () => {
    const context = setup();
    const id = await workspaceWorkflow(context);

    await run(context.workflows.setStatus(ana, id, "archive"));

    expect(
      await failureOf(
        context.workflows.editDraft(ana, id, [
          { op: "update_step", key: "load", patch: { name: "Read it" } },
        ]),
      ),
    ).toBe("Invalid");
    expect(await failureOf(context.workflows.undoDraft(ana, id))).toBe("Invalid");
    expect((await run(context.workflows.get(ana, id))).definition.nodes[0]?.name).toBe(
      "Load the company",
    );
  });

  test("keeps only the newest 50 checkpoints", async () => {
    const context = setup();
    const id = await workspaceWorkflow(context);

    for (let index = 0; index < 55; index += 1)
      // oxlint-disable-next-line no-await-in-loop -- edits are ordered.
      await run(context.workflows.editDraft(ana, id, [{ op: "rename", name: `Name ${index}` }]));

    expect(context.memory.checkpoints.filter((entry) => entry.workflowId === id)).toHaveLength(50);
    expect(context.memory.workflows.get(id)?.name).toBe("Name 54");
  });

  test("a refused edit answers its problems and changes nothing", async () => {
    const context = setup();
    const id = await workspaceWorkflow(context);
    const before = context.memory.workflows.get(id)?.draftDefinition;

    expect(
      await failureOf(context.workflows.editDraft(ana, id, [{ op: "remove_step", key: "nope" }])),
    ).toBe("WorkflowProblems");
    expect(context.memory.workflows.get(id)?.draftDefinition).toEqual(before ?? null);
  });

  test("the step code read gives one step's code", async () => {
    const context = setup();
    const id = await workspaceWorkflow(context);

    expect((await run(context.workflows.stepCode(ana, id, "load"))).code).toContain(
      "export default",
    );
    expect(await failureOf(context.workflows.stepCode(ana, id, "nope"))).toBe("NotFound");
  });
});

describe("publish", () => {
  test("refuses a draft with problems or a long note", async () => {
    const context = setup();
    const id = createId(ID_PREFIXES.workflow);

    await run(context.workflows.create(ana, { id }));

    expect(await failureOf(context.workflows.publish(ana, id, "First"))).toBe("WorkflowProblems");

    const ready = await workspaceWorkflow(context);

    expect(await failureOf(context.workflows.publish(ana, ready, "x".repeat(281)))).toBe("Invalid");
  });

  test("refuses a draft that changed since the member reviewed it", async () => {
    const context = setup();
    const id = await workspaceWorkflow(context);
    const reviewed = await run(context.workflows.get(ana, id));

    // Another member edits the draft while the publish dialog is open.
    await run(
      context.workflows.editDraft(owner, id, [
        { op: "update_step", key: "load", patch: { name: "Changed by someone else" } },
      ]),
    );

    expect(
      await failureOf(
        context.workflows.publish(ana, id, "First", { draftVersion: reviewed.draftVersion }),
      ),
    ).toBe("Invalid");

    // The synced revision the editor reads from the shape (ADR 0042) follows the same rule.
    expect(
      await failureOf(
        context.workflows.publish(ana, id, "First", { draftRevision: reviewed.draftRevision }),
      ),
    ).toBe("Invalid");

    const current = await run(context.workflows.get(ana, id));

    expect(current.draftVersion).not.toBe(reviewed.draftVersion);
    expect(current.draftRevision).toBe((reviewed.draftRevision ?? 0) + 1);
    expect(
      (
        await run(
          context.workflows.publish(ana, id, "First", {
            draftVersion: current.draftVersion,
            draftRevision: current.draftRevision,
          }),
        )
      ).revision,
    ).toBe(1);
  });

  test("makes the next version active, starts the workflow and writes its triggers", async () => {
    const context = setup();
    const id = await workspaceWorkflow(context);
    const published = await run(context.workflows.publish(ana, id, "First version"));

    expect(published.revision).toBe(1);
    expect(context.memory.workflows.get(id)).toMatchObject({
      status: "active",
      customizedAt: null,
    });
    expect(context.memory.triggers.filter((row) => row.workflowId === id)).toMatchObject([
      { type: "event", config: { event: "company.created" }, enabled: true },
    ]);

    const detail = await run(context.workflows.get(ana, id));

    expect(detail).toMatchObject({ activeRevision: 1, draftDiffers: false, problems: [] });

    // A preview version takes a revision too; the next publish counts it.
    context.memory.putVersion({
      id: "wfv_preview",
      workflowId: id,
      revision: 2,
      definition: {},
      source: "preview",
      publishedBy: "u_ana",
      note: null,
      createdAt: new Date(),
    });
    await run(
      context.workflows.editDraft(ana, id, [
        { op: "set_triggers", triggers: [] },
        {
          op: "set_manual",
          manual: { input: [], subject: null, dedupe: false },
        },
      ]),
    );

    expect((await run(context.workflows.get(ana, id))).draftDiffers).toBe(true);
    expect((await run(context.workflows.publish(ana, id, "Manual only"))).revision).toBe(3);
    expect(context.memory.triggers.find((row) => row.workflowId === id)?.enabled).toBe(false);

    const versions = await run(context.workflows.versions(ana, id));

    expect(
      versions.map((version) => [version.revision, version.active, version.publishedByName]),
    ).toEqual([
      [3, true, "Ana"],
      [1, false, "Ana"],
    ]);
    expect(await failureOf(context.workflows.version(ana, id, "wfv_preview"))).toBe("NotFound");
  });

  test("a member's publish of a system workflow marks it changed; a paused one stays paused", async () => {
    const context = setup();

    await run(context.workflows.setStatus(owner, "wfk_system", "pause"));
    await run(context.workflows.publish(owner, "wfk_system", "Tweaked"));

    expect(context.memory.workflows.get("wfk_system")?.customizedAt).toBeInstanceOf(Date);
    expect(context.memory.workflows.get("wfk_system")?.status).toBe("paused");
  });

  test("restore puts a version back as the draft", async () => {
    const context = setup();
    const id = await workspaceWorkflow(context);

    const published = await run(
      context.workflows.versions(ana, id).pipe(
        Effect.andThen(() => context.workflows.publish(ana, id, "v1")),
        Effect.andThen(() => context.workflows.versions(ana, id)),
      ),
    );

    await run(context.workflows.editDraft(ana, id, [{ op: "remove_step", key: "load" }]));
    await run(context.workflows.restoreVersion(ana, id, published[0]?.id ?? ""));

    expect(
      (await run(context.workflows.get(ana, id))).definition.nodes.map((node) => node.key),
    ).toEqual(["load"]);
  });
});

describe("compare and reset", () => {
  test("compare shows a changed system workflow's steps against its preset", async () => {
    const context = setup();
    const unchanged = await run(context.workflows.compare(ana, "wfk_system", "draft"));

    expect(unchanged.same).toBe(true);
    // Without `against`, the draft is compared.
    expect(await run(context.workflows.compare(ana, "wfk_system"))).toEqual(unchanged);

    await run(
      context.workflows.editDraft(owner, "wfk_system", [
        { op: "update_step", key: "load", patch: { name: "Load it" } },
      ]),
    );

    const changed = await run(context.workflows.compare(ana, "wfk_system", "draft"));

    expect(changed.same).toBe(false);
    expect(changed.steps.find((entry) => entry.key === "load")?.status).toBe("changed");
    expect((await run(context.workflows.compare(ana, "wfk_system", "active"))).same).toBe(true);

    const id = await workspaceWorkflow(context);

    expect(await failureOf(context.workflows.compare(ana, id, "draft"))).toBe("Invalid");
  });

  test("reset makes the preset the active version and the draft again (owners and admins)", async () => {
    const context = setup();

    await run(
      context.workflows.editDraft(owner, "wfk_system", [{ op: "remove_step", key: "announce" }]),
    );
    await run(context.workflows.publish(owner, "wfk_system", "Without announce"));

    expect((await run(context.workflows.get(owner, "wfk_system"))).customized).toBe(true);
    expect(await failureOf(context.workflows.reset(ana, "wfk_system"))).toBe("Forbidden");

    await run(context.workflows.reset(owner, "wfk_system"));

    const after = await run(context.workflows.get(owner, "wfk_system"));

    expect(after).toMatchObject({ customized: false, draftDiffers: false, activeRevision: 3 });
    expect(after.definition.nodes.map((node) => node.key)).toEqual(
      research.definition.nodes.map((node) => node.key),
    );
    expect(context.memory.versions.at(-1)).toMatchObject({
      source: "preset_reset",
      publishedBy: null,
    });
  });
});

describe("status", () => {
  test("pause, resume and archive move the status; resume clears a suspension", async () => {
    const context = setup();
    const id = await workspaceWorkflow(context);

    expect(await failureOf(context.workflows.setStatus(ana, id, "pause"))).toBe("Invalid");

    await run(context.workflows.publish(ana, id, "v1"));
    await run(context.workflows.setStatus(ana, id, "pause"));

    expect(context.memory.workflows.get(id)?.status).toBe("paused");

    // Pausing again is a write the shape shows, not an error.
    expect(await failureOf(context.workflows.setStatus(ana, id, "pause"))).toBe("success");

    const workflow = context.memory.workflows.get(id);

    if (workflow)
      context.memory.putWorkflow({
        ...workflow,
        status: "active",
        suspendedReason: "repeated_failures",
      });

    await run(context.workflows.setStatus(ana, id, "resume"));

    expect(context.memory.workflows.get(id)).toMatchObject({
      status: "active",
      suspendedReason: null,
    });

    await run(context.workflows.setStatus(ana, id, "archive"));

    expect(context.memory.workflows.get(id)?.status).toBe("archived");
    expect(await failureOf(context.workflows.run(ana, id, { requestKey: "x" }))).toBe("Invalid");
  });

  test("bulk changes the ones it may and says why it skipped the others", async () => {
    const context = setup();
    const id = await workspaceWorkflow(context);

    await run(context.workflows.publish(ana, id, "v1"));

    const result = await run(context.workflows.bulk(ana, "pause", [id, "wfk_system", "wfk_none"]));

    expect(result.done).toEqual([id]);
    expect(result.skipped.map((entry) => entry.id)).toEqual(["wfk_system", "wfk_none"]);
    expect(result.txid).toBeGreaterThan(0);
  });
});

describe("runs", () => {
  test("a refused start answers a typed error", async () => {
    expect(
      await failureOf(
        setup({ refuse: "not_published" }).workflows.run(ana, "wfk_system", { requestKey: "a" }),
      ),
    ).toBe("Invalid");
    expect(
      await failureOf(
        setup({ refuse: "unavailable" }).workflows.run(ana, "wfk_system", { requestKey: "a" }),
      ),
    ).toBe("AgentUnavailable");
  });

  test("a preview runs the draft as the member who can edit it", async () => {
    const context = setup();
    const id = await workspaceWorkflow(context);

    await run(context.workflows.preview(ana, id, { company_id: "com_1" }));

    expect(context.runs[0]).toMatchObject({
      kind: "preview",
      workflowId: id,
      startedBy: "u_ana",
      input: { company_id: "com_1" },
    });
  });

  test("the run detail has outputs and logs; only the starter or an editor cancels", async () => {
    const context = setup();

    context.memory.putRun(
      {
        id: "wfr_1",
        workspaceId: "ws_a",
        workflowId: "wfk_system",
        versionId: "wfv_preset",
        triggerType: "manual",
        status: "running",
        input: { company_id: "com_1" },
        error: null,
        skippedReason: null,
        startedBy: "u_owner",
        subjectKind: "company",
        subjectId: "com_1",
        createdAt: new Date("2026-11-28T11:00:00Z"),
        startedAt: null,
        finishedAt: null,
      },
      [
        {
          nodeKey: "load",
          nodeName: "Load",
          status: "succeeded",
          output: { big: "x".repeat(9000) },
          error: null,
          wouldDo: null,
          log: "loaded",
          attempt: 1,
          resumeAt: null,
          resumeState: null,
          eveSessionId: null,
          startedAt: null,
          finishedAt: null,
        },
      ],
    );

    const detail = await run(context.workflows.runDetail(ana, "wfk_system", "wfr_1"));

    expect(detail).toMatchObject({
      input: { company_id: "com_1" },
      steps: [{ key: "load", log: "loaded" }],
    });
    expect(await failureOf(context.workflows.cancelRun(ana, "wfk_system", "wfr_1"))).toBe(
      "Forbidden",
    );
    expect(await run(context.workflows.cancelRun(owner, "wfk_system", "wfr_1"))).toEqual({
      canceled: true,
      txid: 42,
    });
    expect(await failureOf(context.workflows.runDetail(ana, "wfk_system", "wfr_none"))).toBe(
      "NotFound",
    );

    const history = await run(context.workflows.subjectRuns(ana, "company", "com_1"));

    expect(history.map((entry) => [entry.id, entry.workflowName])).toEqual([
      ["wfr_1", research.name],
    ]);
  });

  test("the agent's run read waits until the run finishes, and cuts big outputs", async () => {
    const context = setup();

    context.memory.putRun(
      {
        id: "wfr_wait",
        workspaceId: "ws_a",
        workflowId: "wfk_system",
        versionId: "wfv_preset",
        triggerType: "preview",
        status: "running",
        input: null,
        error: null,
        skippedReason: null,
        startedBy: "u_owner",
        subjectKind: null,
        subjectId: null,
        createdAt: new Date(),
        startedAt: null,
        finishedAt: null,
      },
      [
        {
          nodeKey: "load",
          nodeName: "Load",
          status: "succeeded",
          output: { big: "x".repeat(9000) },
          error: null,
          wouldDo: null,
          log: null,
          attempt: 1,
          resumeAt: null,
          resumeState: null,
          eveSessionId: null,
          startedAt: null,
          finishedAt: null,
        },
      ],
    );

    // Nothing finishes: the read answers after the wait, still running.
    const waited = await context.waiting(
      context.workflows.agentRun(owner, "wfk_system", { latest: true, preview: true }, 3),
      3000,
    );

    expect(waited.status).toBe("running");
    expect(String(waited.steps[0]?.output)).toContain("cut at 8 KB");
    // The contract's `items?` is left out for a step that is not an `each` step, never null.
    expect(waited.steps[0] && "items" in waited.steps[0]).toBe(false);

    // The read waits two minutes at most, and a negative wait answers at once.
    const latest = { latest: true, preview: true } as const;

    const longest = await context.waiting(
      context.workflows.agentRun(owner, "wfk_system", latest, 999),
      MAX_WAIT_SECONDS * 1000,
    );

    expect(longest.status).toBe("running");

    const negative = await context.waiting(
      context.workflows.agentRun(owner, "wfk_system", latest, -5),
      0,
    );

    expect(negative.status).toBe("running");

    context.memory.setRun("wfr_wait", { status: "succeeded" });

    const done = await run(
      context.workflows.agentRun(owner, "wfk_system", { runId: "wfr_wait" }, 120),
    );

    expect(done.status).toBe("succeeded");

    const batch = {
      nodeKey: "load",
      items: ["com_1"],
      output: null,
      error: null,
      startedAt: null,
      finishedAt: null,
    };

    context.memory.putRun(
      {
        id: "wfr_each",
        workspaceId: "ws_a",
        workflowId: "wfk_system",
        versionId: "wfv_preset",
        triggerType: "preview",
        status: "succeeded",
        input: null,
        error: null,
        skippedReason: null,
        startedBy: "u_owner",
        subjectKind: null,
        subjectId: null,
        createdAt: new Date(),
        startedAt: null,
        finishedAt: null,
      },
      [
        {
          nodeKey: "load",
          nodeName: "Load",
          status: "succeeded",
          output: null,
          error: null,
          wouldDo: null,
          log: null,
          attempt: 1,
          resumeAt: null,
          resumeState: null,
          eveSessionId: null,
          startedAt: null,
          finishedAt: null,
        },
      ],
      [
        { ...batch, index: 0, status: "succeeded" },
        { ...batch, index: 1, status: "failed" },
        { ...batch, index: 2, status: "succeeded" },
      ],
    );

    const each = await run(
      context.workflows.agentRun(owner, "wfk_system", { runId: "wfr_each" }, 0),
    );

    expect(each.steps[0]?.items).toEqual({ succeeded: 2, failed: 1, total: 3 });
    expect(
      await failureOf(
        context.workflows.agentRun(owner, "wfk_system", { latest: true, preview: false }, 0),
      ),
    ).toBe("NotFound");
  });
});

describe("editor chat", () => {
  test("a chat whose session ended moves to a new session", async () => {
    const context = setup();

    await run(context.workflows.chat(ana, "wfk_system"));
    context.ended.add("ses_1");

    const after = await run(context.workflows.chat(ana, "wfk_system"));

    expect(after.session.sessionId).toBe("ses_2");

    const request = new Request("http://api.test/x", { method: "POST" });

    await run(context.workflows.forward(ana, "wfk_system", "/eve/v1/session/ses_2", request));

    expect(context.forwarded).toEqual(["/eve/v1/session/ses_2"]);
    expect(
      await failureOf(
        context.workflows.forward(ana, "wfk_system", "/eve/v1/session/ses_1", request),
      ),
    ).toBe("NotFound");
  });

  test("one session per workflow and member, and the proxy forwards only that session", async () => {
    const context = setup();
    const first = await run(context.workflows.chat(ana, "wfk_system"));
    const again = await run(context.workflows.chat(ana, "wfk_system"));

    expect(first.session.sessionId).toBe("ses_1");
    expect(again.session.sessionId).toBe("ses_1");
    expect(context.sessions[0]?.caller).toMatchObject({ workflowId: "wfk_system", name: "Ana" });

    const request = new Request("http://api.test/x", { method: "POST" });

    await run(context.workflows.forward(ana, "wfk_system", "/eve/v1/session/ses_1", request));

    expect(context.forwarded).toEqual(["/eve/v1/session/ses_1"]);

    const refused = await Promise.all(
      ["/eve/v1/session", "/eve/v1/session/ses_2", "/eve/v1/session/ses_1/end"].map((path) =>
        failureOf(context.workflows.forward(ana, "wfk_system", path, request)),
      ),
    );

    expect(refused).toEqual(["NotFound", "NotFound", "NotFound"]);

    // The owner has no session yet, so none of Ana's is theirs.
    expect(
      await failureOf(
        context.workflows.forward(owner, "wfk_system", "/eve/v1/session/ses_1", request),
      ),
    ).toBe("NotFound");
  });
});

describe("fill limit", () => {
  test("is the fill-field workflow's each limit, else the preset's", async () => {
    const context = setup();

    expect(await run(context.workflows.fillLimit("ws_a"))).toBe(2000);
  });
});

describe("Fill the rest", () => {
  const target = { id: "fdf_stage", entity: "company", label: "Funding stage", count: 2 };

  test("estimates the target's records against the fill limit", async () => {
    const context = setup();

    expect(await run(context.workflows.fillEstimate(ana, target))).toEqual({
      count: 2,
      max: 2000,
      entity: "company",
      label: "Funding stage",
    });
  });

  test("starts one fill-field run per field, keyed by the press", async () => {
    const context = setup();
    const press = { refill: true, pressId: "press_1" };

    expect(await run(context.workflows.startFill(ana, target, press))).toEqual({
      runId: "wfr_fill",
      existing: false,
    });
    expect(context.presetRuns).toEqual([
      {
        workspaceId: "ws_a",
        presetKey: "fill-field",
        kind: "manual",
        input: { field_id: "fdf_stage", refill: true },
        requestKey: "fill:fdf_stage:press_1",
        dedupeKey: "field:fdf_stage",
        startedBy: "u_ana",
      },
    ]);
  });

  test("refuses more records than one fill allows, and starts nothing", async () => {
    const context = setup();

    const refused = await run(
      Effect.flip(
        context.workflows.startFill(
          ana,
          { ...target, count: 2001 },
          { refill: false, pressId: "p" },
        ),
      ),
    );

    expect(refused).toMatchObject({
      _tag: "FillTooLarge",
      count: 2001,
      max: 2000,
      message:
        "Funding stage has 2001 empty records, more than one fill allows (2000). An owner or admin can raise the limit in the Fill a field workflow.",
    });
    expect(context.presetRuns).toEqual([]);
  });

  test("an engine that is off is AgentUnavailable; another refusal is Invalid", async () => {
    const press = { refill: false, pressId: "p" };

    expect(
      await failureOf(setup({ refuse: "unavailable" }).workflows.startFill(ana, target, press)),
    ).toBe("AgentUnavailable");
    expect(
      await failureOf(setup({ refuse: "not_found" }).workflows.startFill(ana, target, press)),
    ).toBe("Invalid");
  });
});
