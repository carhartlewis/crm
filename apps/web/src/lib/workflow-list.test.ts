import { describe, expect, test } from "bun:test";
import { parseRunsTarget, runsTarget } from "./record-runs.ts";
import type { WorkflowRow, WorkflowRunRow, WorkflowTriggerRow } from "./synced-workflows.ts";
import {
  archiveTitle,
  bulkActions,
  bulkMessage,
  NOT_PUBLISHED,
  rowActions,
  shownRows,
  statusRank,
  workflowHref,
  workflowListRows,
} from "./workflow-list.ts";

const NOW = Date.parse("2026-11-28T12:00:00Z");

const workflow = (patch: Partial<WorkflowRow> = {}): WorkflowRow => ({
  id: "wfk_1",
  workspace_id: "ws1",
  owner_kind: "workspace",
  preset_key: null,
  preset_version: null,
  customized_at: null,
  name: "Post wins",
  description: "",
  status: "active",
  draft_graph: { nodes: [], edges: [], triggers: [], manual: null },
  draft_problems: [],
  draft_differs: false,
  draft_revision: 1,
  active_version_id: "wfv_1",
  concurrency: 5,
  consecutive_failures: 0,
  suspended_reason: null,
  created_by: "u1",
  created_at: "2026-11-01T00:00:00Z",
  updated_at: "2026-11-01T00:00:00Z",
  ...patch,
});

const trigger = (patch: Partial<WorkflowTriggerRow> = {}): WorkflowTriggerRow => ({
  id: "wft_1",
  workspace_id: "ws1",
  workflow_id: "wfk_1",
  type: "event",
  config: { event: "company.created" },
  enabled: true,
  next_run_at: null,
  created_at: "2026-11-01T00:00:00Z",
  updated_at: "2026-11-01T00:00:00Z",
  ...patch,
});

const run = (patch: Partial<WorkflowRunRow> = {}): WorkflowRunRow => ({
  id: "wfr_1",
  workspace_id: "ws1",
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
  status: "succeeded",
  skipped_reason: null,
  error: null,
  started_by: null,
  acts_as: null,
  created_at: "2026-11-28T10:00:00Z",
  started_at: null,
  finished_at: null,
  ...patch,
});

describe("workflowListRows", () => {
  test("names the triggers, the last run, the next run and the week's failures", () => {
    const [row] = workflowListRows({
      workflows: [workflow()],
      triggers: [
        trigger(),
        trigger({
          id: "wft_2",
          type: "schedule",
          config: { every: "day", timezone: "UTC" },
          next_run_at: "2026-11-29T09:00:00Z",
        }),
      ],
      runs: [
        run({ id: "wfr_old", status: "failed", created_at: "2026-11-10T00:00:00Z" }),
        run({ id: "wfr_2", status: "failed", created_at: "2026-11-27T00:00:00Z" }),
        run({ id: "wfr_3", status: "running", created_at: "2026-11-28T11:00:00Z" }),
        run({ id: "wfr_p", trigger_type: "preview", created_at: "2026-11-28T11:30:00Z" }),
      ],
      now: NOW,
    });

    expect(row?.triggers[0]).toBe("When a company is created");
    expect(row?.triggers).toHaveLength(2);
    expect(row?.lastRun).toEqual({ state: "running", at: "2026-11-28T11:00:00Z" });
    expect(row?.nextRunAt).toBe("2026-11-29T09:00:00Z");
    expect(row?.failures).toBe(1);
    expect(row?.live).toBe(true);
  });

  test("a draft never published says so, and a system workflow is marked", () => {
    const [row] = workflowListRows({
      workflows: [workflow({ status: "draft", active_version_id: null, owner_kind: "system" })],
      triggers: [],
      runs: [],
      now: NOW,
    });

    expect(row?.triggers).toEqual([NOT_PUBLISHED]);
    expect(row?.system).toBe(true);
    expect(row?.status.word).toBe("Draft");
    expect(row?.lastRun).toBeNull();
    expect(row?.live).toBe(false);
  });

  test("a manual-only workflow starts when someone presses Run", () => {
    const [row] = workflowListRows({ workflows: [workflow()], triggers: [], runs: [], now: NOW });

    expect(row?.triggers).toEqual(["When someone presses Run"]);
  });

  test("a paused workflow has no next run, and suspended outranks active", () => {
    const rows = workflowListRows({
      workflows: [
        workflow({ id: "a", status: "paused" }),
        workflow({ id: "b", suspended_reason: "repeated_failures" }),
      ],
      triggers: [trigger({ workflow_id: "a", next_run_at: "2026-11-29T09:00:00Z" })],
      runs: [],
      now: NOW,
    });

    expect(rows[0]?.nextRunAt).toBeNull();
    expect(rows[1]?.status.key).toBe("suspended");
    expect(statusRank(rows[1]!)).toBeLessThan(statusRank(rows[0]!));
  });
});

describe("the list's filters and actions", () => {
  const rows = workflowListRows({
    workflows: [
      workflow({ id: "a" }),
      workflow({ id: "b", status: "paused" }),
      workflow({ id: "c", status: "archived" }),
    ],
    triggers: [],
    runs: [],
    now: NOW,
  });

  test("archived workflows show only with ?archived=1", () => {
    expect(shownRows(rows, false).map((row) => row.id)).toEqual(["a", "b"]);
    expect(shownRows(rows, true).map((row) => row.id)).toEqual(["c"]);
  });

  test("bulk and row actions offer only what would change something", () => {
    expect(bulkActions(rows.slice(0, 1))).toEqual({ pause: true, resume: false, archive: true });
    expect(bulkActions(rows.slice(2))).toEqual({ pause: false, resume: false, archive: false });
    expect(rowActions(rows[1]!)).toEqual({ pause: false, resume: true, archive: true });
  });

  test("the bulk message names what changed and why the rest did not", () => {
    expect(bulkMessage("pause", { done: ["a", "b"], skipped: [] })).toEqual({
      ok: true,
      text: "2 workflows paused.",
    });
    expect(
      bulkMessage("resume", { done: ["a"], skipped: [{ message: "It is archived." }] }).text,
    ).toBe("1 workflow resumed. 1 left as it was: It is archived.");
    expect(bulkMessage("archive", { done: [], skipped: [{ message: "No." }] }).ok).toBe(false);
  });
});

describe("links", () => {
  test("the editor link carries the run and the step", () => {
    expect(workflowHref("wfk_1")).toBe("/workflows/wfk_1");
    expect(workflowHref("wfk_1", { run: "wfr_9", step: "fill" })).toBe(
      "/workflows/wfk_1?run=wfr_9&step=fill",
    );
  });

  test("the runs sheet target reads back what it wrote, and nothing else", () => {
    expect(parseRunsTarget(runsTarget("company", "com_1"))).toEqual({
      kind: "company",
      id: "com_1",
    });
    expect(parseRunsTarget("field:fld_1")).toBeNull();
    expect(parseRunsTarget("company:")).toBeNull();
    expect(parseRunsTarget(null)).toBeNull();
  });
});

describe("archiveTitle", () => {
  test("counts in the right number", () => {
    expect(archiveTitle(1)).toBe("Archive 1 workflow?");
    expect(archiveTitle(3)).toBe("Archive 3 workflows?");
  });
});
