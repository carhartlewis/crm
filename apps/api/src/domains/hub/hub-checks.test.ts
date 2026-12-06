import { describe, expect, test } from "bun:test";
import type { EventType } from "@comp/core/events";
import { type HubListener, ListenerError } from "@comp/core/events/listener";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { CHECKS, checkDefinition, checkPresetKey } from "@comp/workflows/checks";
import type { WorkflowDefinition, WorkflowNode } from "@comp/workflows/definition";
import type { WorkflowPreset } from "@comp/workflows/presets";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { ProvisionPresets, Provisioning } from "../workflows/workflow-provision.ts";
import { createMemoryWorkflowStore } from "../workflows/workflow-store-memory.ts";
import { definitionJson, WorkflowStore } from "../workflows/workflow-store.ts";
import { AGENT_WAIT_TEXT, BEHIND_TEXT, DONE_RETENTION_MS, MAX_ATTEMPTS } from "./core/rules.ts";
import { createMemoryHubStore, type MemoryTx } from "./hub-store-memory.ts";
import type { DeliveryKey } from "./hub-store.ts";
import { makeTestHub } from "./testing.ts";

/**
 * Each delivery is a run of the workspace's check workflow (ADR 0057, spec 10.2), and a paused
 * check holds its deliveries until a resume, which reconciles.
 */

const WS = "ws_checks";
const OWNER = "u_owner";
const T0 = Date.parse("2026-12-03T10:00:00Z");
const EVENTS: readonly EventType[] = ["control.updated"];

const preset = (definition = checkDefinition("evidence", EVENTS)): WorkflowPreset => ({
  key: checkPresetKey("evidence"),
  version: 1,
  name: CHECKS.evidence.name,
  description: CHECKS.evidence.description,
  concurrency: 5,
  definition,
});

const slack: WorkflowNode = {
  key: "post",
  name: "Post to Slack",
  label: "#security",
  kind: "notify",
  inputs: [{ name: "summary", description: "What the check wrote" }],
  outputs: [],
  tools: [],
  code: "export default async ({ inputs }) => ({ posted: inputs.summary })",
  agent: null,
  each: null,
};

const withSlack = (definition: WorkflowDefinition): WorkflowDefinition => ({
  ...definition,
  nodes: [...definition.nodes, slack],
  edges: [...definition.edges, { from: "check", to: "post" }],
});

async function setup(options: { readonly fail?: (attempt: number) => ListenerError | null } = {}) {
  let clock = T0;
  const now = () => clock;
  const workflows = createMemoryWorkflowStore({ now, members: [`${WS}:${OWNER}`] });

  const memory = createMemoryHubStore({
    outbox: workflows.outbox,
    runs: workflows.runSink,
    workspaces: [WS],
    start: T0,
  });

  const applied: string[] = [];
  const reconciled: string[] = [];
  let attempts = 0;
  let published = 0;

  // The evidence listener in miniature: it counts one proof per event it applies.
  const listener: HubListener<MemoryTx, Record<never, never>, unknown> = {
    id: "evidence",
    version: 1,
    events: EVENTS,
    emits: [],
    apply: (events, _prepared, ctx) =>
      Effect.gen(function* () {
        attempts += 1;

        const failure = options.fail?.(attempts) ?? null;

        if (failure) return yield* failure;

        for (const event of events) {
          ctx.tally("proofs_added");
          ctx.tx.onCommit(() => void applied.push(event.subjectId));
        }
      }),
    reconcile: (workspaceId, ctx) =>
      Effect.sync(() => ctx.tx.onCommit(() => void reconciled.push(workspaceId))),
  };

  const delivers: DeliveryKey[] = [];
  const reconciles: string[] = [];
  const runJobs: string[] = [];

  const hub = makeTestHub({
    store: memory.store,
    listeners: [listener],
    writers: () => ({}),
    jobs: {
      deliver: (key) =>
        Effect.sync(() => {
          delivers.push(key);
        }),
      reconcile: (state, _daily, tag) =>
        Effect.sync(() => {
          reconciles.push(`${state.listener}:${state.workspaceId}:${tag}`);
        }),
      wake: () => Effect.void,
    },
    runs: {
      run: (runId) =>
        Effect.sync(() => {
          runJobs.push(runId);
        }),
    },
    now,
  });

  // The workspace's check, as the hub's provisioning makes it.
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* TestClock.setTime(now());
      yield* (yield* Provisioning).provisionWorkspace(WS);
    }).pipe(
      Effect.provide(
        Provisioning.layer.pipe(
          Layer.provide([
            Layer.succeed(WorkflowStore, workflows.store),
            Layer.succeed(ProvisionPresets, { presets: [preset()], retired: [] }),
          ]),
          Layer.provideMerge(TestClock.layer()),
        ),
      ),
    ),
  );

  const check = workflows.workflows().find((row) => row.presetKey === "check:evidence");

  if (!check) throw new Error("no check workflow");

  const key = (subjectKey: string): DeliveryKey => ({
    listener: "evidence",
    workspaceId: WS,
    subjectKey,
  });

  const record = (subjectId: string) =>
    hub.recordNow([
      { workspaceId: WS, type: "control.updated", subjectId, payload: { change: "status" } },
    ]);

  return {
    hub,
    memory,
    workflows,
    check,
    applied,
    reconciled,
    delivers,
    reconciles,
    runJobs,
    key,
    record,
    tick: (ms: number) => {
      clock += ms;
    },
    /** Publishes a definition as the check's active version, as an owner would. */
    publish: (definition: WorkflowDefinition) => {
      const id = `wfv_published_${(published += 1)}`;

      workflows.addVersion({
        id,
        workspaceId: WS,
        workflowId: check.id,
        revision: 2,
        definition: definitionJson(definition),
        source: "member",
        publishedBy: OWNER,
      });
      workflows.patchWorkflow(check.id, { activeVersionId: id, customizedAt: new Date(T0) });
    },
    /** A check's pause or resume as `Workflows.setStatus` writes it in one transaction. */
    setPaused: (paused: boolean) => {
      workflows.patchWorkflow(check.id, { status: paused ? "paused" : "active" });
      memory.holdDeliveries(WS, "evidence", paused);
    },
  };
}

const runOf = (env: Awaited<ReturnType<typeof setup>>, subjectId: string) => {
  const runs = env.workflows.runs().filter((run) => run.subjectId === subjectId);

  expect(runs).toHaveLength(1);

  const [run] = runs;

  if (!run) throw new Error("no run");

  return run;
};

describe("runs of a check (ADR 0057)", () => {
  test("provisioning makes the check with the listener's events as its triggers", async () => {
    const env = await setup();

    expect(env.check).toMatchObject({ ownerKind: "system", status: "active", presetVersion: 1 });
    expect(
      env.workflows.triggerRows().map((row) => [row.workflowId, row.type, row.config]),
    ).toEqual([[env.check.id, "event", { event: "control.updated" }]]);
  });

  test("a delivery runs once and records one run with the built-in step's summary", async () => {
    const env = await setup();
    const control = createId(ID_PREFIXES.control);

    await env.record(control);
    expect(await env.hub.dispatch()).toMatchObject({ deliveries: 1, runs: 0, checkRuns: 1 });

    const queued = runOf(env, control);

    expect(queued).toMatchObject({
      workflowId: env.check.id,
      driver: "hub",
      status: "queued",
      triggerType: "event",
      actsAs: null,
    });
    expect(env.memory.deliveries()[0]?.runId).toBe(queued.id);
    expect(env.workflows.stepOf(queued.id, "check")?.status).toBe("pending");

    expect(await env.hub.deliver(env.key(control))).toBe("done");
    expect(await env.hub.deliver(env.key(control))).toBe("idle");
    expect(await env.hub.dispatch()).toMatchObject({ events: 0, checkRuns: 0 });

    const run = runOf(env, control);

    expect(env.applied).toEqual([control]);
    expect(run).toMatchObject({ status: "succeeded", driver: "hub", error: null });
    expect(run.startedAt).not.toBeNull();
    expect(env.workflows.stepOf(run.id, "check")).toMatchObject({
      status: "succeeded",
      attempt: 1,
      output: { summary: { batch: 1, written: { proofs_added: 1 }, emitted: 0 } },
    });
    // No added steps: the engine gets nothing.
    expect(env.runJobs).toEqual([]);
  });

  test("a batch writes its summary to each of its runs", async () => {
    const env = await setup();
    const control = createId(ID_PREFIXES.control);

    await env.record(control);
    await env.record(control);
    await env.hub.dispatch();
    await env.hub.deliver(env.key(control));

    const runs = env.workflows.runs();

    expect(runs.map((run) => run.status)).toEqual(["succeeded", "succeeded"]);

    for (const run of runs)
      expect(env.workflows.stepOf(run.id, "check")?.output).toEqual({
        summary: { batch: 2, written: { proofs_added: 2 }, emitted: 0 },
      });
  });

  test("a failure waits with backoff, and fails the run after 8 attempts", async () => {
    const env = await setup({
      fail: () => new ListenerError({ code: "upstream", message: "Jev is down" }),
    });

    const control = createId(ID_PREFIXES.control);

    await env.record(control);
    await env.hub.dispatch();
    expect(await env.hub.deliver(env.key(control))).toBe("failed");

    const waiting = runOf(env, control);

    expect(waiting).toMatchObject({ status: "waiting", error: "upstream: Jev is down" });
    expect(env.workflows.stepOf(waiting.id, "check")).toMatchObject({
      status: "waiting",
      attempt: 1,
      resumeAt: env.memory.deliveries()[0]?.nextAttemptAt,
    });

    for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt += 1) {
      env.tick(3_600_000);
      // oxlint-disable-next-line no-await-in-loop -- one attempt after another.
      await env.hub.deliver(env.key(control));
    }

    const failed = runOf(env, control);

    expect(failed.status).toBe("failed");
    expect(failed.finishedAt).not.toBeNull();
    expect(env.workflows.stepOf(failed.id, "check")).toMatchObject({
      status: "failed",
      attempt: MAX_ATTEMPTS,
      error: "upstream: Jev is down",
    });
  });

  test("agent_off waits for the agent without an attempt; rows behind a failure wait queued", async () => {
    const env = await setup({
      fail: (attempt) =>
        attempt === 1 ? new ListenerError({ code: "agent_off", message: "No agent" }) : null,
    });

    const control = createId(ID_PREFIXES.control);

    await env.record(control);
    await env.hub.dispatch();
    await env.hub.deliver(env.key(control));

    expect(runOf(env, control)).toMatchObject({ status: "waiting", error: AGENT_WAIT_TEXT });
    expect(env.memory.deliveries()[0]?.attempts).toBe(0);
    expect(BEHIND_TEXT).toBe("Waits for an earlier delivery");
  });

  test("added steps go to the engine after the built-in step", async () => {
    const env = await setup();
    const control = createId(ID_PREFIXES.control);

    env.publish(withSlack(preset().definition));
    await env.record(control);
    await env.hub.dispatch();

    const queued = runOf(env, control);

    expect(env.workflows.stepOf(queued.id, "post")?.status).toBe("pending");

    await env.hub.deliver(env.key(control));

    const handed = runOf(env, control);

    expect(handed).toMatchObject({ status: "queued", driver: "engine", actsAs: OWNER });
    expect(env.workflows.stepOf(handed.id, "check")?.status).toBe("succeeded");
    expect(env.workflows.stepOf(handed.id, "post")?.status).toBe("pending");
    expect(env.runJobs).toEqual([handed.id]);
  });

  test("while the check is suspended the added steps are skipped and the run ends", async () => {
    const env = await setup();
    const control = createId(ID_PREFIXES.control);

    env.publish(withSlack(preset().definition));
    env.workflows.patchWorkflow(env.check.id, { suspendedReason: "repeated_failures" });
    await env.record(control);
    await env.hub.dispatch();
    await env.hub.deliver(env.key(control));

    const run = runOf(env, control);

    expect(run).toMatchObject({ status: "succeeded", driver: "hub", skippedReason: "suspended" });
    expect(env.workflows.stepOf(run.id, "post")?.status).toBe("skipped");
    expect(env.applied).toEqual([control]);
    expect(env.runJobs).toEqual([]);
  });

  test("succeeded hub runs go with their done deliveries after 7 days", async () => {
    const env = await setup();
    const control = createId(ID_PREFIXES.control);

    await env.record(control);
    await env.hub.dispatch();
    await env.hub.deliver(env.key(control));

    env.tick(DONE_RETENTION_MS + 60_000);

    expect((await env.hub.repair()).pruned).toEqual({ deliveries: 1, events: 1, runs: 1 });
    expect(env.workflows.runs()).toEqual([]);
  });
});

describe("pausing a check (ADR 0057)", () => {
  test("a paused check holds new deliveries and runs nothing; resume runs them and reconciles", async () => {
    const env = await setup();
    const control = createId(ID_PREFIXES.control);

    env.setPaused(true);
    await env.record(control);

    // Dispatch inserts the row held, and queues no deliver job for it.
    expect(await env.hub.dispatch()).toMatchObject({ deliveries: 0, checkRuns: 1 });
    expect(env.memory.deliveries().map((row) => row.status)).toEqual(["paused"]);
    expect(env.delivers).toEqual([]);
    expect(await env.hub.deliver(env.key(control))).toBe("idle");
    expect(runOf(env, control).status).toBe("queued");

    // Nothing fails or reconciles while paused.
    env.tick(DONE_RETENTION_MS * 2);
    expect(await env.hub.reconcile("evidence", WS, false)).toBe(false);
    expect((await env.hub.repair()).reconciles).toBe(0);
    expect(env.memory.deliveries().map((row) => row.status)).toEqual(["paused"]);
    expect(env.memory.events()).toHaveLength(1);
    expect(env.applied).toEqual([]);
    expect(env.reconciled).toEqual([]);

    env.setPaused(false);
    expect(await env.hub.resumed(WS, "evidence")).toBe(1);
    expect(env.delivers).toEqual([env.key(control)]);
    expect(env.reconciles).toEqual([`evidence:${WS}:resume.${T0 + DONE_RETENTION_MS * 2}`]);

    expect(await env.hub.deliver(env.key(control))).toBe("done");
    expect(await env.hub.reconcile("evidence", WS, false)).toBe(true);
    expect(env.applied).toEqual([control]);
    expect(env.reconciled).toEqual([WS]);
    expect(runOf(env, control).status).toBe("succeeded");
  });

  test("a pause that commits after dispatch holds the pending rows at the claim", async () => {
    const env = await setup();
    const control = createId(ID_PREFIXES.control);

    await env.record(control);
    await env.hub.dispatch();

    // The status changed, but the rows were not moved (a race with dispatch).
    env.workflows.patchWorkflow(env.check.id, { status: "paused" });

    expect(await env.hub.deliver(env.key(control))).toBe("idle");
    expect(env.memory.deliveries().map((row) => row.status)).toEqual(["paused"]);
    expect(env.applied).toEqual([]);
  });

  test("other workspaces and listeners keep running", async () => {
    const env = await setup();
    const control = createId(ID_PREFIXES.control);

    env.setPaused(true);
    await env.hub.recordNow([
      {
        workspaceId: "ws_other",
        type: "control.updated",
        subjectId: control,
        payload: { change: "status" },
      },
    ]);
    await env.hub.dispatch();

    expect(env.memory.deliveries().map((row) => [row.workspaceId, row.status, row.runId])).toEqual([
      ["ws_other", "pending", null],
    ]);
    expect(
      await env.hub.deliver({ listener: "evidence", workspaceId: "ws_other", subjectKey: control }),
    ).toBe("done");
  });
});
