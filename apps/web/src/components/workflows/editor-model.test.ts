import { describe, expect, test } from "bun:test";
import type { RunView, WorkflowStepView } from "@comp/ui/patterns/workflow/types";
import type { WorkflowRow, WorkflowVersionRow } from "../../lib/synced-workflows.ts";
import {
  canResetCheck,
  chatMode,
  editorWorkflow,
  itemState,
  logEntries,
  manualDefaults,
  manualFieldError,
  manualFields,
  manualLabel,
  recordKindOf,
  manualInput,
  presetBanner,
  publishState,
  publishSummary,
  runLabel,
  runNowBlock,
  runOptions,
  runTimeline,
  selectedStep,
  shownRunId,
  statusActions,
  stepItems,
  versionEntries,
  versionItems,
} from "./editor-model.ts";

const step = (key: string, extra: Partial<WorkflowStepView> = {}): WorkflowStepView => ({
  key,
  name: key.toUpperCase(),
  label: "",
  kind: "process",
  each: null,
  inputs: [],
  outputs: [],
  grants: [],
  agent: null,
  hasCode: true,
  ...extra,
});

const graph = { nodes: [], edges: [], triggers: [], manual: null };

/** A check's built-in step as the synced draft has it. */
const checkNode = {
  key: "check",
  name: "Keep evidence up to date",
  label: "Built in",
  kind: "builtin",
  inputs: [],
  outputs: [{ name: "summary", description: "What the check wrote" }],
  tools: [],
  agent: null,
  each: null,
  hasCode: false,
};

describe("publishState", () => {
  test("has three states", () => {
    expect(publishState({ activeVersionId: null, draftDiffers: true })).toBe("new");
    expect(publishState({ activeVersionId: "wfv_2", draftDiffers: true })).toBe("changes");
    expect(publishState({ activeVersionId: "wfv_2", draftDiffers: false })).toBe("published");
  });
});

describe("runNowBlock", () => {
  const published = { status: "active", activeVersionId: "wfv_1", system: false, presetKey: null };

  test("runs a published workflow with no live run", () => {
    expect(runNowBlock(published, false)).toBeNull();
  });

  test("says why it cannot run", () => {
    expect(runNowBlock({ ...published, status: "archived" }, false)).toContain("Archived");
    expect(runNowBlock({ ...published, activeVersionId: null }, false)).toContain("Publish");
    expect(runNowBlock(published, true)).toContain("already going");
  });

  test("a check never runs by hand", () => {
    const check = { ...published, system: true, presetKey: "check:evidence" };

    expect(runNowBlock(check, false)).toContain("can't run by hand");
    // A retired preset is a system workflow but not a check.
    expect(runNowBlock({ ...check, presetKey: "fill-field" }, false)).toBeNull();
  });
});

describe("manual input", () => {
  const input = [
    { name: "company_id", type: "string", description: "The company.", required: true },
    { name: "limit", type: "number", description: "", required: false },
    { name: "notify", type: "boolean", description: "", required: false },
  ] as const;

  const fields = [
    { ...input[0], label: "Company", record: "company" },
    { ...input[1], label: "Limit", record: null },
    { ...input[2], label: "Notify", record: null },
  ] as const;

  test("reads the fields Run now asks for", () => {
    expect(manualFields({ manual: { input, subject: null, dedupe: false } })).toEqual(fields);
    expect(manualFields({ manual: null })).toEqual([]);
    expect(manualFields({ manual: { input: [{ required: true }] } })).toEqual([]);
  });

  test("a field names its record by the run's subject or by its name", () => {
    expect(recordKindOf("company_id", null)).toBe("company");
    expect(recordKindOf("field_id", null)).toBe("field");
    expect(recordKindOf("target", { kind: "deal", from: "target" })).toBe("deal");
    expect(recordKindOf("target", { kind: "user", from: "target" })).toBeNull();
    expect(recordKindOf("note", null)).toBeNull();
    expect(manualLabel("company_id")).toBe("Company");
    expect(manualLabel("max_items")).toBe("Max items");
  });

  test("checks each value", () => {
    expect(manualFieldError(fields[0], " ")).toBe("Enter a value.");
    expect(manualFieldError(fields[0], "com_1")).toBeUndefined();
    expect(manualFieldError(fields[1], "")).toBeUndefined();
    expect(manualFieldError(fields[1], "ten")).toBe("Enter a number.");
    expect(manualFieldError(fields[2], "")).toBeUndefined();
  });

  test("types the input and leaves out empty optional fields", () => {
    expect(manualDefaults(fields)).toEqual({ company_id: "", limit: "", notify: "" });
    expect(manualInput(fields, { company_id: " com_1 ", limit: "", notify: "true" })).toEqual({
      company_id: "com_1",
      notify: true,
    });
    expect(manualInput(fields, { company_id: "com_1", limit: "5", notify: "" })).toEqual({
      company_id: "com_1",
      limit: 5,
      notify: false,
    });
  });
});

describe("statusActions", () => {
  test("offers what the status allows", () => {
    expect(statusActions("active")).toEqual(["pause", "archive"]);
    expect(statusActions("suspended")).toEqual(["resume", "archive"]);
    expect(statusActions("draft")).toEqual(["archive"]);
    expect(statusActions("archived")).toEqual([]);
  });

  test("a check pauses and resumes but never archives", () => {
    expect(statusActions("active", true)).toEqual(["pause"]);
    expect(statusActions("paused", true)).toEqual(["resume"]);
    expect(statusActions("suspended", true)).toEqual(["resume"]);
  });
});

describe("chatMode and canResetCheck", () => {
  test("members see a system workflow read-only; managers add steps after a check", () => {
    expect(chatMode({ canEdit: false, check: "evidence" })).toBe("read-only");
    expect(chatMode({ canEdit: true, check: "evidence" })).toBe("add-after-check");
    expect(chatMode({ canEdit: true, check: null })).toBe("write");
  });

  test("only a changed check offers Reset to default, to owners and admins", () => {
    expect(canResetCheck({ check: "tasks", canEdit: true, customized: true })).toBe(true);
    expect(canResetCheck({ check: "tasks", canEdit: true, customized: false })).toBe(false);
    expect(canResetCheck({ check: "tasks", canEdit: false, customized: true })).toBe(false);
    expect(canResetCheck({ check: null, canEdit: true, customized: true })).toBe(false);
  });
});

describe("presetBanner", () => {
  test("shows only for a system workflow with a newer preset", () => {
    expect(presetBanner({ system: true, presetUpdate: 4 })?.lead).toContain("Version 4");
    expect(presetBanner({ system: true, presetUpdate: null })).toBeNull();
    expect(presetBanner({ system: false, presetUpdate: 4 })).toBeNull();
  });
});

describe("runs", () => {
  const runs = [
    { id: "wfr_a", trigger_type: "manual", created_at: "2026-11-28T09:00:00.000Z" },
    { id: "wfr_b", trigger_type: "preview", created_at: "2026-11-28T10:30:00.000Z" },
  ];

  test("labels a run by how it started and when", () => {
    expect(
      runLabel({ trigger_type: "preview", created_at: "2026-11-28T10:30:00.000Z" }, "UTC"),
    ).toBe("Preview · 28 Nov, 10:30");
    expect(runLabel({ trigger_type: "other", created_at: "nope" })).toBe("Run");
  });

  test("lists runs newest first", () => {
    expect(runOptions(runs, "UTC").map((option) => option.id)).toEqual(["wfr_b", "wfr_a"]);
  });

  test("shows the picked run, else the newest", () => {
    expect(shownRunId(runs, "wfr_a")).toBe("wfr_a");
    expect(shownRunId(runs, "wfr_gone")).toBe("wfr_b");
    expect(shownRunId(runs, null)).toBe("wfr_b");
    expect(shownRunId([], null)).toBeNull();
  });
});

const run: RunView = {
  id: "wfr_1",
  state: "running",
  preview: false,
  queuedAt: "2026-11-28T09:00:00.000Z",
  startedAt: "2026-11-28T09:00:01.000Z",
  finishedAt: null,
  queue: null,
  steps: {
    load: {
      state: "succeeded",
      startedAt: "2026-11-28T09:00:02.000Z",
      finishedAt: "2026-11-28T09:00:03.500Z",
      output: '{ "ok": true }',
    },
    write: {
      state: "failed",
      startedAt: "2026-11-28T09:00:04.000Z",
      finishedAt: "2026-11-28T09:00:05.000Z",
      error: "The company was archived.\nMore detail",
    },
    notify: { state: "not_run", startedAt: null, finishedAt: null },
  },
};

const view = { nodes: [step("load"), step("write"), step("notify")] };

describe("logEntries", () => {
  test("a Started line, then each step that started, in time order", () => {
    const lines = logEntries(run, view);

    expect(lines.map((line) => line.id)).toEqual(["trigger", "load", "write"]);
    expect(lines[1]).toMatchObject({ step: "LOAD", message: "Succeeded · 1.5s" });
    expect(lines[1]?.output).toBe('{ "ok": true }');
    expect(lines[2]).toMatchObject({ message: "The company was archived.", state: "failed" });
  });

  test("a queued run has no lines yet", () => {
    expect(logEntries({ ...run, startedAt: null, steps: {} }, view)).toEqual([]);
  });
});

describe("runTimeline", () => {
  test("the trigger first, then every step, with the error kept", () => {
    const timeline = runTimeline(run, view);

    expect(timeline.running).toBe(true);
    expect(timeline.rows.map((row) => row.id)).toEqual(["trigger", "load", "write", "notify"]);
    expect(timeline.rows[2]?.error).toContain("archived");
    expect(timeline.rows[3]).toMatchObject({ state: "not_run", startedAt: null });
  });

  test("a finished run does not move", () => {
    expect(runTimeline({ ...run, state: "succeeded" }, view).running).toBe(false);
  });
});

describe("selectedStep", () => {
  test("finds a step; the trigger and unknown keys have no detail", () => {
    expect(selectedStep(view, "write")?.name).toBe("WRITE");
    expect(selectedStep(view, "trigger")).toBeUndefined();
    expect(selectedStep(view, "gone")).toBeUndefined();
    expect(selectedStep(view, null)).toBeUndefined();
  });
});

/** One synced batch of an `each` step, with the records it could not find. */
const batch = (index: number, status: string, notFound: readonly string[], node_key = "fill") => ({
  node_key,
  index,
  status,
  items: ["com_1", "com_2"],
  output: { filled: 1, unanswered: notFound.length, not_found: [...notFound] },
});

describe("stepItems", () => {
  test("one row per batch of the step, in batch order, and the records nobody found", () => {
    const { items, notFound } = stepItems(
      [
        batch(1, "pending", ["com_9", "com_8"]),
        batch(0, "succeeded", ["com_9"]),
        batch(0, "succeeded", ["com_7"], "other"),
      ],
      "fill",
    );

    expect(items).toEqual([
      { index: 0, state: "succeeded", label: "Batch 1 · 2 records" },
      { index: 1, state: "queued", label: "Batch 2 · 2 records" },
    ]);
    expect(notFound).toEqual(["com_9", "com_8"]);
  });

  test("a step that is not an each step has no rows", () => {
    expect(stepItems([], "load")).toEqual({ items: [], notFound: [] });
  });

  test("maps batch statuses", () => {
    expect(itemState("failed")).toBe("failed");
    expect(itemState("odd")).toBe("not_run");
  });
});

describe("publishSummary", () => {
  test("lists blockers, triggers, steps, writes and apps once each", () => {
    const app = { name: "Slack", logo: null };

    const summary = publishSummary(
      {
        problems: [{ path: "nodes[0].code", message: "Step 1 has no code." }],
        check: null,
        definition: {
          ...graph,
          triggers: [{ type: "event", event: "company.created", enabled: true }],
        },
      },
      {
        nodes: [
          step("a", { grants: [{ name: "update_company", access: "write" }] }),
          step("b", {
            grants: [
              { name: "update_company", access: "write" },
              { name: "Slack", access: "write", app },
            ],
          }),
        ],
      },
    );

    expect(summary.blockers).toEqual(["Step 1 has no code."]);
    expect(summary.startsWhen).toEqual(["When a company is created"]);
    expect(summary.steps).toEqual(["A", "B"]);
    expect(summary.writes).toEqual(["update_company", "Slack"]);
    expect(summary.apps).toEqual([app]);
  });

  test("a check starts on its events as one line, never by hand", () => {
    const summary = publishSummary(
      {
        problems: [],
        check: "evidence",
        definition: {
          ...graph,
          nodes: [{ ...checkNode }],
          triggers: [
            { type: "event", event: "company.created", enabled: true },
            { type: "event", event: "contact.created", enabled: true },
          ],
        },
      },
      { nodes: [] },
    );

    expect(summary.startsWhen).toEqual(["Starts on 2 events"]);
  });
});

describe("versionItems", () => {
  test("says where each version came from", () => {
    const base = {
      revision: 1,
      publishedByName: null,
      note: null,
      createdAt: "2026-11-28T09:00:00.000Z",
      active: false,
    };

    const items = versionItems([
      { ...base, id: "wfv_3", source: "member", publishedByName: "Ana", note: "Faster" },
      { ...base, id: "wfv_2", source: "preset_reset" },
      { ...base, id: "wfv_1", source: "preset", active: true },
    ]);

    expect(items.map((item) => item.source)).toEqual([
      "Published by Ana",
      "Reset to the preset",
      "Preset",
    ]);
    expect(items[0]?.note).toBe("Faster");
    expect(items[1]?.note).toBeUndefined();
    expect(items[2]?.active).toBe(true);
  });
});

const versionRow = (patch: Partial<WorkflowVersionRow>): WorkflowVersionRow => ({
  id: "wfv_1",
  workspace_id: "ws1",
  workflow_id: "wfk_1",
  revision: 1,
  source: "member",
  published_by: null,
  note: null,
  created_at: "2026-11-28T09:00:00.000Z",
  ...patch,
});

describe("versionEntries", () => {
  test("lists this workflow's published versions newest first, with names and the active one", () => {
    const entries = versionEntries(
      [
        versionRow({ id: "wfv_1", revision: 1, source: "preset" }),
        versionRow({ id: "wfv_2", revision: 2, source: "preview" }),
        versionRow({ id: "wfv_3", revision: 3, published_by: "u1", note: "Faster" }),
        versionRow({ id: "wfv_4", revision: 4, published_by: "u_left" }),
        versionRow({ id: "wfv_x", workflow_id: "wfk_other", revision: 9 }),
      ],
      { id: "wfk_1", active_version_id: "wfv_3" },
      (userId) => (userId === "u1" ? "Ana" : null),
    );

    expect(entries.map((entry) => [entry.id, entry.active, entry.publishedByName])).toEqual([
      ["wfv_4", false, null],
      ["wfv_3", true, "Ana"],
      ["wfv_1", false, null],
    ]);
    expect(versionItems(entries).map((item) => item.source)).toEqual([
      "Published",
      "Published by Ana",
      "Preset",
    ]);
  });
});

const syncedGraph = {
  nodes: [
    {
      key: "load",
      name: "Load",
      label: "Companies",
      kind: "read",
      inputs: [],
      outputs: [],
      tools: [],
      agent: null,
      each: null,
      hasCode: true,
    },
  ],
  edges: [{ from: "trigger", to: "load" }],
  triggers: [],
  manual: null,
};

const workflowRow = (patch: Partial<WorkflowRow> = {}): WorkflowRow => ({
  id: "wfk_1",
  workspace_id: "ws1",
  owner_kind: "workspace",
  preset_key: null,
  preset_version: null,
  customized_at: null,
  name: "Post wins",
  description: "",
  status: "active",
  draft_graph: syncedGraph,
  draft_problems: [{ path: "nodes[0].code", message: "Step 1 has no code." }],
  draft_differs: true,
  draft_revision: 7,
  active_version_id: "wfv_2",
  concurrency: 5,
  consecutive_failures: 0,
  suspended_reason: null,
  created_by: "u1",
  created_at: "2026-11-01T00:00:00Z",
  updated_at: "2026-11-01T00:00:00Z",
  ...patch,
});

const detailRead = {
  canEdit: false,
  presetUpdate: 4,
  definition: graph,
  problems: [],
  draftDiffers: false,
};

describe("editorWorkflow", () => {
  test("reads the draft graph, problems and revision from the synced row", () => {
    const workflow = editorWorkflow(
      workflowRow(),
      [versionRow({ id: "wfv_2", revision: 2 })],
      detailRead,
    );

    expect(workflow.definition).toBe(syncedGraph);
    expect(workflow.problems).toEqual([{ path: "nodes[0].code", message: "Step 1 has no code." }]);
    expect(workflow.draftDiffers).toBe(true);
    expect(workflow.draftRevision).toBe(7);
    expect(workflow.activeVersionId).toBe("wfv_2");
    expect(workflow.activeRevision).toBe(2);
    expect(workflow.system).toBe(false);
    expect(workflow.customized).toBe(false);
  });

  test("takes only what never syncs from the detail read", () => {
    const workflow = editorWorkflow(
      workflowRow({ owner_kind: "system", customized_at: "2026-11-02T00:00:00Z" }),
      [],
      detailRead,
    );

    expect(workflow.canEdit).toBe(false);
    expect(workflow.presetUpdate).toBe(4);
    expect(workflow.system).toBe(true);
    expect(workflow.check).toBeNull();
    expect(workflow.customized).toBe(true);
    // Published, but the version has not synced yet: still published, revision unknown.
    expect(workflow.activeRevision).toBeNull();
    expect(publishState(workflow)).toBe("changes");
  });

  test("a row at revision 0 has no derived draft yet: the detail read's draft stands in", () => {
    const workflow = editorWorkflow(
      workflowRow({
        draft_revision: 0,
        draft_graph: graph,
        draft_problems: [],
        draft_differs: true,
      }),
      [],
      { ...detailRead, definition: syncedGraph, draftDiffers: false },
    );

    expect(workflow.definition).toBe(syncedGraph);
    expect(workflow.draftDiffers).toBe(false);
    expect(workflow.draftRevision).toBe(0);
  });

  test("a system workflow from a check: preset is a check", () => {
    const workflow = editorWorkflow(
      workflowRow({ owner_kind: "system", preset_key: "check:evidence" }),
      [],
      detailRead,
    );

    expect(workflow.check).toBe("evidence");
    // A workspace's own workflow is never a check, whatever its preset key says.
    expect(
      editorWorkflow(workflowRow({ preset_key: "check:evidence" }), [], detailRead).check,
    ).toBeNull();
  });

  test("a never published workflow has no active revision", () => {
    const workflow = editorWorkflow(workflowRow({ active_version_id: null }), [], detailRead);

    expect(workflow.activeRevision).toBeNull();
    expect(publishState(workflow)).toBe("new");
  });
});
