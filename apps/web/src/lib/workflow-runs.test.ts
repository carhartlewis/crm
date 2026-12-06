import { describe, expect, test } from "bun:test";
import type { WorkflowGraph } from "@comp/core/api";
import { RUN_STATE } from "@comp/ui/patterns/workflow/run-state";
import type {
  WorkflowRunRow,
  WorkflowStepItemRow,
  WorkflowStepRunRow,
  WorkflowTriggerRow,
} from "./synced-workflows.ts";
import {
  builtinNode,
  captureWaitView,
  checkOf,
  checkSummaryText,
  checkTriggerViews,
  failuresByWorkflow,
  fieldFill,
  lastRun,
  liveRun,
  MANUAL_SENTENCE,
  nextRun,
  nextRunWords,
  queuePosition,
  readTrigger,
  runState,
  runView,
  signinIdOf,
  stepRunState,
  subjectRuns,
  triggerViews,
  triggerWords,
  workflowStatus,
  workflowView,
  wouldDoLines,
} from "./workflow-runs.ts";

const run = (patch: Partial<WorkflowRunRow> = {}): WorkflowRunRow => ({
  id: "wfr_1",
  workspace_id: "ws",
  workflow_id: "wfk_1",
  version_id: "wfv_1",
  trigger_type: "event",
  event_id: null,
  trigger_id: null,
  scheduled_slot: null,
  request_key: null,
  dedupe_key: null,
  subject_kind: null,
  subject_id: null,
  status: "running",
  skipped_reason: null,
  error: null,
  started_by: null,
  acts_as: null,
  created_at: "2026-11-28T09:00:00.000Z",
  started_at: "2026-11-28T09:00:01.000Z",
  finished_at: null,
  ...patch,
});

const step = (patch: Partial<WorkflowStepRunRow> = {}): WorkflowStepRunRow => ({
  id: "wfs_1",
  workspace_id: "ws",
  run_id: "wfr_1",
  node_key: "load",
  node_name: "Load",
  status: "pending",
  error: null,
  would_do: null,
  attempt: 0,
  resume_at: null,
  eve_session_id: null,
  lease_until: null,
  created_at: "2026-11-28T09:00:00.000Z",
  started_at: null,
  finished_at: null,
  ...patch,
});

const item = (patch: Partial<WorkflowStepItemRow> = {}): WorkflowStepItemRow => ({
  id: "wfi_1",
  workspace_id: "ws",
  run_id: "wfr_1",
  node_key: "fill",
  index: 0,
  status: "pending",
  error: null,
  attempt: 0,
  eve_session_id: null,
  lease_until: null,
  created_at: "2026-11-28T09:00:00.000Z",
  started_at: null,
  finished_at: null,
  ...patch,
});

const trigger = (patch: Partial<WorkflowTriggerRow> = {}): WorkflowTriggerRow => ({
  id: "wft_1",
  workspace_id: "ws",
  workflow_id: "wfk_1",
  type: "schedule",
  config: { cron: "0 9 * * 1", timezone: "Europe/London" },
  enabled: true,
  next_run_at: "2026-11-30T09:00:00.000Z",
  created_at: "2026-11-28T09:00:00.000Z",
  updated_at: "2026-11-28T09:00:00.000Z",
  ...patch,
});

const node = (
  key: string,
  patch: Partial<WorkflowGraph["nodes"][number]> = {},
): WorkflowGraph["nodes"][number] => ({
  key,
  name: key,
  label: "",
  kind: "process",
  inputs: [],
  outputs: [],
  tools: [],
  agent: null,
  each: null,
  hasCode: true,
  ...patch,
});

describe("trigger words", () => {
  test("reads a definition's triggers and a synced row's config the same way", () => {
    expect(readTrigger({ type: "event", event: "company.created", enabled: true })).toEqual({
      type: "event",
      event: "company.created",
      enabled: true,
    });

    expect(
      readTrigger({
        type: "schedule",
        schedule: { cron: "0 9 * * 1", timezone: "UTC" },
        enabled: false,
      }),
    ).toEqual({ type: "schedule", cron: "0 9 * * 1", timezone: "UTC", enabled: false });

    expect(readTrigger(trigger({ config: { every: "day", timezone: "UTC" } }))).toEqual({
      type: "schedule",
      every: "day",
      timezone: "UTC",
      enabled: true,
    });

    expect(readTrigger({ type: "webhook" })).toBeNull();
    expect(readTrigger({ type: "schedule", schedule: { cron: "0 9 * * 1" } })).toBeNull();
  });

  test("says how a workflow starts, enabled triggers only", () => {
    expect(
      triggerWords([
        { type: "event", event: "company.created", enabled: true },
        { type: "schedule", schedule: { cron: "0 9 * * 1", timezone: "UTC" }, enabled: true },
        { type: "event", event: "deal.created", enabled: false },
      ]),
    ).toEqual(["When a company is created", "Every Monday at 9:00 UTC"]);
  });

  test("a cadence names how often, not the minute the workflow picked", () => {
    expect(triggerWords([trigger({ config: { every: "week", timezone: "UTC" } })])).toEqual([
      "Every week",
    ]);
  });

  test("the manual line shows with a manual input, or when nothing else starts it", () => {
    expect(triggerWords([])).toEqual([MANUAL_SENTENCE]);
    expect(
      triggerWords([{ type: "event", event: "contact.created", enabled: true }], { manual: true }),
    ).toEqual(["When a contact is created", "When someone presses Run"]);
  });

  test("the capsule adds the next run from the matching synced row", () => {
    const views = triggerViews(
      {
        triggers: [
          {
            type: "schedule",
            schedule: { cron: "0 9 * * 1", timezone: "Europe/London" },
            enabled: true,
          },
        ],
        manual: null,
      },
      [trigger()],
      Date.parse("2026-11-28T12:00:00.000Z"),
      "UTC",
    );

    expect(views).toEqual([
      {
        kind: "schedule",
        sentence: "Every Monday at 9:00 Europe/London",
        next: "Next: Mon 09:00",
      },
    ]);
  });

  test("the next run names the date when it is a week or more away", () => {
    expect(
      nextRunWords("2026-12-25T09:00:00.000Z", Date.parse("2026-11-28T12:00:00.000Z"), "UTC"),
    ).toBe("Next: 25 Dec, 09:00");
    expect(nextRunWords("not a date", 0)).toBe("");
  });

  test("the next run of an active workflow is its soonest enabled schedule", () => {
    const active = { id: "wfk_1", status: "active", suspended_reason: null };

    const rows = [
      trigger({ next_run_at: "2026-12-01T09:00:00.000Z" }),
      trigger({ id: "wft_2", next_run_at: "2026-11-29T09:00:00.000Z" }),
      trigger({ id: "wft_3", enabled: false, next_run_at: "2026-11-28T13:00:00.000Z" }),
      trigger({ id: "wft_4", workflow_id: "wfk_2", next_run_at: "2026-11-28T13:00:00.000Z" }),
    ];

    expect(nextRun(active, rows)).toBe("2026-11-29T09:00:00.000Z");
    expect(nextRun({ ...active, status: "paused" }, rows)).toBeNull();
    expect(nextRun({ ...active, suspended_reason: "repeated_failures" }, rows)).toBeNull();
  });
});

describe("workflow status", () => {
  test("a suspension shows over active or paused, archived wins over both", () => {
    expect(workflowStatus({ status: "draft", suspended_reason: null })).toEqual({
      key: "draft",
      word: "Draft",
    });
    expect(workflowStatus({ status: "active", suspended_reason: null }).word).toBe("Active");
    expect(workflowStatus({ status: "paused" }).word).toBe("Paused");
    expect(workflowStatus({ status: "active", suspended_reason: "publisher_left" }).key).toBe(
      "suspended",
    );
    expect(workflowStatus({ status: "archived", suspendedReason: "publisher_left" }).key).toBe(
      "archived",
    );
  });
});

describe("run states", () => {
  const code = { agent: null, each: null };

  const agent = {
    agent: { skill: "research-company", task: "", returns: [], permissionMode: "auto" },
    each: null,
  };

  const each = {
    agent: null,
    each: { from: "record_ids", batch: 10, maxItems: 2000, failWhen: "all" },
  };

  test("every state is a key of RUN_STATE", () => {
    const states = [
      stepRunState(undefined, code, "queued"),
      stepRunState(step({ status: "running" }), agent, "running"),
      stepRunState(step({ status: "failed", error: "[outcome_unknown] boom" }), code, "failed"),
      runState(run({ status: "succeeded", skipped_reason: "nothing to do" })),
    ];

    for (const state of states) expect(RUN_STATE[state]).toBeDefined();
  });

  test("a step that has not started reads from its run", () => {
    expect(stepRunState(undefined, code, "queued")).toBe("queued");
    expect(stepRunState(step(), code, "running")).toBe("not_run");
    expect(stepRunState(step(), code, "canceled")).toBe("canceled");
    expect(stepRunState(step(), code, "succeeded")).toBe("not_run");
  });

  test("agent and each steps work; a code step waits on comp.wait", () => {
    expect(stepRunState(step({ status: "waiting" }), agent, "waiting")).toBe("agent_working");
    expect(stepRunState(step({ status: "waiting" }), each, "waiting")).toBe("each_running");
    expect(stepRunState(step({ status: "running" }), code, "running")).toBe("running");
    expect(stepRunState(step({ status: "waiting" }), code, "waiting")).toBe("waiting");
  });

  test("a failed write with an unknown outcome is not a plain failure", () => {
    expect(stepRunState(step({ status: "failed", error: "boom" }), code, "failed")).toBe("failed");
    expect(
      stepRunState(step({ status: "failed", error: "[outcome_unknown] boom" }), code, "failed"),
    ).toBe("outcome_unknown");
    expect(runState(run({ status: "failed", error: "Step a: [outcome_unknown] boom" }))).toBe(
      "outcome_unknown",
    );
  });

  test("a run shows what it waits on, and a skip", () => {
    expect(runState(run({ status: "waiting" }), ["succeeded", "agent_working"])).toBe(
      "agent_working",
    );
    expect(runState(run({ status: "waiting" }), ["each_running"])).toBe("each_running");
    expect(runState(run({ status: "waiting" }), ["waiting"])).toBe("waiting");
    expect(runState(run({ status: "running" }), [])).toBe("running");
    expect(runState(run({ status: "succeeded", skipped_reason: "fresh" }))).toBe("skipped");
    expect(runState(run({ status: "canceled" }))).toBe("canceled");
  });

  test("the queue position counts the workflow's queued runs, oldest first", () => {
    const runs = [
      run({ id: "a", status: "queued", created_at: "2026-11-28T09:00:00.000Z" }),
      run({ id: "b", status: "queued", created_at: "2026-11-28T09:01:00.000Z" }),
      run({ id: "c", status: "queued", workflow_id: "other" }),
      run({ id: "d", status: "running" }),
    ];

    expect(queuePosition(runs, "b")).toBe(2);
    expect(queuePosition(runs, "a")).toBe(1);
    expect(queuePosition(runs, "d")).toBeUndefined();
  });
});

describe("views", () => {
  const graph: WorkflowGraph = {
    nodes: [
      node("load", {
        kind: "read",
        tools: [
          { kind: "comp", tool: "get_company" },
          { kind: "comp", tool: "set_field_value" },
        ],
      }),
      node("fill", {
        kind: "agent",
        hasCode: false,
        agent: {
          skill: "fill-field",
          task: "Fill it",
          returns: [{ name: "filled", type: "number", description: "" }],
          permissionMode: "auto",
        },
        each: { from: "record_ids", batch: 10, maxItems: 2000, failWhen: "all" },
        tools: [{ kind: "app", connectionId: "slack", access: "write" }],
      }),
      node("odd", { kind: "teleport" }),
    ],
    edges: [
      { from: "trigger", to: "load" },
      { from: "load", to: "fill" },
    ],
    triggers: [{ type: "event", event: "company.created", enabled: true }],
    manual: null,
  };

  test("the canvas graph has grants with access, apps by name, and known kinds", () => {
    const view = workflowView(graph, {
      app: (id) => (id === "slack" ? { name: "Slack", logo: "/slack.png" } : undefined),
    });

    expect(view.nodes.map((shown) => shown.kind)).toEqual(["read", "agent", "process"]);
    expect(view.nodes[0]?.grants).toEqual([
      { name: "get_company", access: "read" },
      { name: "set_field_value", access: "write" },
    ]);
    expect(view.nodes[1]?.grants).toEqual([
      { name: "Slack", access: "write", app: { name: "Slack", logo: "/slack.png" } },
    ]);
    expect(view.nodes[1]?.each).toEqual({ batch: 10 });
    expect(view.nodes[1]?.agent?.skill).toBe("fill-field");
    expect(view.edges).toEqual(graph.edges);
    expect(view.triggers).toEqual([{ kind: "event", sentence: "When a company is created" }]);
  });

  test("a run view maps each step, its batches, and the output and log the run's own shape adds", () => {
    const view = runView({
      run: run({ status: "waiting" }),
      steps: [
        {
          ...step({
            node_key: "load",
            status: "succeeded",
            started_at: "2026-11-28T09:00:01.000Z",
            finished_at: "2026-11-28T09:00:02.000Z",
            would_do: [{ tool: "set_field_value", summary: "Set Funding on Acme" }, { tool: "x" }],
          }),
          output: { company_id: "com_1" },
          log: "loaded",
        },
        step({ node_key: "fill", status: "waiting" }),
      ],
      items: [
        item({ status: "succeeded" }),
        item({ index: 1, status: "failed" }),
        item({ index: 2, status: "running" }),
        item({ index: 0, node_key: "other" }),
      ],
      nodes: graph.nodes,
    });

    expect(view.state).toBe("agent_working");
    expect(view.preview).toBe(false);
    expect(view.steps.load).toEqual({
      state: "succeeded",
      startedAt: "2026-11-28T09:00:01.000Z",
      finishedAt: "2026-11-28T09:00:02.000Z",
      output: JSON.stringify({ company_id: "com_1" }, null, 2),
      wouldDo: ["Set Funding on Acme", "x"],
      log: "loaded",
    });
    expect(view.steps.fill?.state).toBe("agent_working");
    expect(view.steps.fill?.items).toEqual({ succeeded: 1, failed: 1, total: 3 });
    expect(view.steps.odd?.state).toBe("not_run");
  });

  test("a queued run's steps carry its queue position", () => {
    const queued = run({ id: "q", status: "queued" });
    const view = runView({ run: queued, steps: [], nodes: [node("a")], runs: [queued] });

    expect(view.steps.a).toEqual({
      state: "queued",
      startedAt: null,
      finishedAt: null,
      queuePosition: 1,
    });
  });

  test("would-do lines read summaries, then tool names, and skip the rest", () => {
    expect(wouldDoLines(null)).toBeUndefined();
    expect(wouldDoLines([])).toBeUndefined();
    expect(wouldDoLines([{ summary: "A" }, { tool: "b" }, 3, {}])).toEqual(["A", "b"]);
  });
});

describe("system checks", () => {
  const checkNode = node("check", {
    name: "Keep evidence up to date",
    label: "Built in",
    kind: "builtin",
    hasCode: false,
    outputs: [{ name: "summary", description: "What the check wrote" }],
  });

  const events = ["company.created", "contact.created", "deal.created"].map((event) => ({
    type: "event",
    event,
    enabled: true,
  }));

  const check: WorkflowGraph = {
    nodes: [checkNode, node("post", { kind: "notify" })],
    edges: [
      { from: "trigger", to: "check" },
      { from: "check", to: "post" },
    ],
    triggers: events,
    manual: null,
  };

  test("a check is a system workflow from a check: preset", () => {
    expect(checkOf({ owner_kind: "system", preset_key: "check:signals" })).toBe("signals");
    expect(checkOf({ system: true, presetKey: "check:vendor-scans" })).toBe("vendor-scans");
    expect(checkOf({ owner_kind: "workspace", preset_key: "check:signals" })).toBeNull();
    expect(checkOf({ owner_kind: "system", preset_key: "fill-field" })).toBeNull();
    expect(checkOf({ owner_kind: "system", preset_key: "check:nope" })).toBeNull();
    expect(checkOf({ owner_kind: "system", preset_key: null })).toBeNull();
  });

  test("a check's triggers read as one start line, never the manual line", () => {
    expect(triggerWords(events, { check: "signals" })).toEqual(["Starts on 3 events"]);
    expect(triggerWords([], { check: "vendor-scans" })).toEqual([
      "On each connection's scan interval",
    ]);
    expect(
      checkTriggerViews("signals", [...events, { type: "event", event: "x", enabled: false }]),
    ).toEqual([{ kind: "event", sentence: "Starts on 3 events" }]);
    expect(checkTriggerViews("vendor-scans", [])).toEqual([
      { kind: "schedule", sentence: "On each connection's scan interval" },
    ]);
  });

  test("the canvas shows the built-in step locked, with what it does and when it starts", () => {
    const view = workflowView(check, { description: "Keeps evidence current.", check: "evidence" });

    expect(view.triggers).toEqual([{ kind: "event", sentence: "Starts on 3 events" }]);
    expect(view.nodes[0]).toEqual({
      key: "check",
      name: "Keep evidence up to date",
      label: "Built in",
      kind: "builtin",
      each: null,
      inputs: [],
      outputs: [{ name: "summary", description: "What the check wrote" }],
      grants: [],
      agent: null,
      hasCode: false,
      builtin: { description: "Keeps evidence current.", starts: "Starts on 3 events" },
    });
    expect(view.nodes[1]?.kind).toBe("notify");
    expect(builtinNode(check.nodes)?.key).toBe("check");
    expect(builtinNode([node("load")])).toBeUndefined();
  });

  test("a check's summary reads as words; a scan's says what it found", () => {
    expect(
      checkSummaryText({
        batch: 3,
        written: { proofs_added: 2, tasks_opened: 1, signals: 0 },
        emitted: 1,
      }),
    ).toBe("Wrote: 2 proofs added, 1 task opened.\nEmitted 1 event.\nApplied with 2 other events.");
    expect(checkSummaryText({ batch: 1, written: {}, emitted: 0 })).toBe("Nothing to change.");
    expect(
      checkSummaryText({
        scanId: "vsc_1",
        vendorId: "ven_1",
        connectionId: "cnx_1",
        coverage: 0.9,
        found: 4,
        reopened: 1,
        fixed: 0,
      }),
    ).toBe("Found 4 findings.\nReopened 1.");
    expect(checkSummaryText({ anything: 1 })).toBeUndefined();
  });

  test("the run view shows the built-in step's summary in words", () => {
    const view = runView({
      run: run({ status: "succeeded" }),
      steps: [
        {
          ...step({ node_key: "check", status: "succeeded" }),
          output: { batch: 1, written: { signals: 1 }, emitted: 0 },
          log: null,
        },
      ],
      nodes: check.nodes,
    });

    expect(view.steps.check?.output).toBe("Wrote: 1 signal.");
  });
});

describe("the list's columns", () => {
  const now = Date.parse("2026-11-28T12:00:00.000Z");

  test("failures in the last 7 days, without previews", () => {
    const counts = failuresByWorkflow(
      [
        run({ status: "failed", created_at: "2026-11-27T12:00:00.000Z" }),
        run({ status: "failed", created_at: "2026-11-28T11:00:00.000Z" }),
        run({ status: "failed", created_at: "2026-11-20T12:00:00.000Z" }),
        run({ status: "failed", trigger_type: "preview", created_at: "2026-11-28T11:00:00.000Z" }),
        run({ status: "succeeded", created_at: "2026-11-28T11:00:00.000Z" }),
        run({ status: "failed", workflow_id: "wfk_2", created_at: "2026-11-28T11:00:00.000Z" }),
      ],
      now,
    );

    expect(counts.get("wfk_1")).toBe(2);
    expect(counts.get("wfk_2")).toBe(1);
  });

  test("the last run is the newest that is not a preview; a live run blocks Run now", () => {
    const runs = [
      run({ id: "old", status: "succeeded", created_at: "2026-11-27T09:00:00.000Z" }),
      run({ id: "new", status: "failed", created_at: "2026-11-28T09:00:00.000Z" }),
      run({
        id: "pv",
        trigger_type: "preview",
        status: "running",
        created_at: "2026-11-28T10:00:00.000Z",
      }),
    ];

    expect(lastRun(runs, "wfk_1")?.id).toBe("new");
    expect(lastRun(runs, "wfk_2")).toBeUndefined();
    expect(liveRun(runs, "wfk_1")).toBeUndefined();
    expect(liveRun(runs, "wfk_1", { previews: true })?.id).toBe("pv");
  });

  test("a field's fill is its newest run with that run's batch progress", () => {
    const runs = [
      run({
        id: "f1",
        subject_kind: "field",
        subject_id: "fld_1",
        status: "succeeded",
        created_at: "2026-11-27T09:00:00.000Z",
      }),
      run({
        id: "f2",
        subject_kind: "field",
        subject_id: "fld_1",
        status: "running",
        created_at: "2026-11-28T09:00:00.000Z",
      }),
      run({ id: "f3", subject_kind: "field", subject_id: "fld_2" }),
    ];

    const fill = fieldFill(
      runs,
      [
        { run_id: "f2", status: "succeeded" },
        { run_id: "f2", status: "pending" },
        { run_id: "f1", status: "succeeded" },
      ],
      "fld_1",
    );

    expect(fill?.run.id).toBe("f2");
    expect(fill?.live).toBe(true);
    expect(fill?.progress).toEqual({ succeeded: 1, failed: 0, total: 2 });
    expect(fieldFill(runs, [], "fld_9")).toBeNull();
  });
});

describe("a record's workflow runs", () => {
  test("its runs newest first, without previews, each with its workflow's name", () => {
    const subject = { subject_kind: "company", subject_id: "com_1" } as const;

    const runs = subjectRuns(
      [
        run({ id: "wfr_old", ...subject, created_at: "2026-11-27T09:00:00.000Z" }),
        run({
          id: "wfr_new",
          ...subject,
          workflow_id: "wfk_2",
          created_at: "2026-11-28T09:00:00.000Z",
        }),
        run({ id: "wfr_preview", ...subject, trigger_type: "preview" }),
        run({ id: "wfr_other", subject_kind: "company", subject_id: "com_2" }),
        run({ id: "wfr_contact", subject_kind: "contact", subject_id: "com_1" }),
        run({
          id: "wfr_gone",
          ...subject,
          workflow_id: "wfk_gone",
          created_at: "2026-11-26T09:00:00.000Z",
        }),
      ],
      [
        { id: "wfk_1", name: "Post wins" },
        { id: "wfk_2", name: "Research" },
      ],
      "company",
      "com_1",
    );

    expect(runs.map(({ run: shown, workflowName }) => [shown.id, workflowName])).toEqual([
      ["wfr_new", "Research"],
      ["wfr_old", "Post wins"],
      ["wfr_gone", "Untitled workflow"],
    ]);
  });
});

describe("what a waiting capture step waits for (ADR 0061)", () => {
  const signins = [{ id: "bsn_1", label: "google.com" }];

  test("a lost sign-in asks to sign in, with the sign-in's name, not a timer", () => {
    expect(captureWaitView({ reason: "needs_login", signinId: "bsn_1" }, signins)).toEqual({
      word: "Needs sign-in",
      line: "Sign in to google.com again",
      action: "Sign in",
    });
    // A step from before the reason was kept waits for a sign-in too.
    expect(captureWaitView({ signinId: "bsn_1" }, signins)?.action).toBe("Sign in");
  });

  test("the desktop app and the agent's judge have no button: nobody needs to act", () => {
    expect(captureWaitView({ reason: "desktop", signinId: "bsn_1" }, signins)).toMatchObject({
      word: "Waiting for desktop",
    });
    expect(
      captureWaitView({ reason: "judge", signinId: "bsn_1" }, signins)?.action,
    ).toBeUndefined();
  });

  test("any other wait keeps its timer", () => {
    expect(captureWaitView({ resume: "later" }, signins)).toBeUndefined();
    expect(captureWaitView(null, signins)).toBeUndefined();
    expect(signinIdOf({ reason: "needs_login", signinId: "bsn_1" })).toBe("bsn_1");
    expect(signinIdOf(null)).toBeUndefined();
  });

  test("the run view puts it on the waiting step only", () => {
    const view = runView({
      run: run({ status: "running" }),
      steps: [
        {
          ...step({
            node_key: "capture",
            status: "waiting",
            resume_at: "2026-12-07T21:59:00.000Z",
          }),
          resume_state: { reason: "needs_login", signinId: "bsn_1" },
        },
      ],
      nodes: [{ key: "capture", agent: null, each: null, kind: "read" }],
      signins,
    });

    expect(view.steps["capture"]).toMatchObject({
      state: "waiting",
      waitingFor: { word: "Needs sign-in", action: "Sign in" },
    });
  });
});

describe("a stopped run", () => {
  test("its waiting step shows as stopped, not as waiting", () => {
    expect(stepRunState(step({ status: "waiting" }), undefined, "canceled")).toBe("canceled");
    expect(stepRunState(step({ status: "waiting" }), undefined, "waiting")).toBe("waiting");
  });
});
