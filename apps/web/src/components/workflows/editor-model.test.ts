import { describe, expect, test } from "bun:test";
import type { RunView, WorkflowStepView } from "@crm/ui/patterns/workflow/types";
import {
  itemState,
  logEntries,
  manualDefaults,
  manualFieldError,
  manualFields,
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

describe("publishState", () => {
  test("has three states", () => {
    expect(publishState({ activeRevision: null, draftDiffers: true })).toBe("new");
    expect(publishState({ activeRevision: 2, draftDiffers: true })).toBe("changes");
    expect(publishState({ activeRevision: 2, draftDiffers: false })).toBe("published");
  });
});

describe("runNowBlock", () => {
  const published = { status: "active", activeRevision: 1, definition: graph };

  test("runs a published workflow with no live run", () => {
    expect(runNowBlock(published, false)).toBeNull();
  });

  test("says why it cannot run", () => {
    expect(runNowBlock({ ...published, status: "archived" }, false)).toContain("Archived");
    expect(runNowBlock({ ...published, activeRevision: null }, false)).toContain("Publish");
    expect(runNowBlock(published, true)).toContain("already going");
  });
});

describe("manual input", () => {
  const fields = [
    { name: "company_id", type: "string", description: "The company.", required: true },
    { name: "limit", type: "number", description: "", required: false },
    { name: "notify", type: "boolean", description: "", required: false },
  ] as const;

  test("reads the fields Run now asks for", () => {
    expect(manualFields({ manual: { input: fields, subject: null, dedupe: false } })).toEqual(
      fields,
    );
    expect(manualFields({ manual: null })).toEqual([]);
    expect(manualFields({ manual: { input: [{ required: true }] } })).toEqual([]);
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

/** One batch of an opened `each` step, with the records it could not find. */
const batch = (index: number, status: string, notFound: readonly string[]) => ({
  index,
  status,
  items: ["com_1", "com_2"],
  output: { filled: 1, unanswered: notFound.length, not_found: notFound },
  error: null,
  startedAt: null,
  finishedAt: null,
});

describe("stepItems", () => {
  test("one row per batch, and the records nobody found", () => {
    const { items, notFound } = stepItems({
      items: [batch(0, "succeeded", ["com_9"]), batch(1, "pending", ["com_9", "com_8"])],
    });

    expect(items).toEqual([
      { index: 0, state: "succeeded", label: "Batch 1 · 2 records" },
      { index: 1, state: "queued", label: "Batch 2 · 2 records" },
    ]);
    expect(notFound).toEqual(["com_9", "com_8"]);
  });

  test("a step that is not an each step has no rows", () => {
    expect(stepItems(undefined)).toEqual({ items: [], notFound: [] });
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
});

describe("versionItems", () => {
  test("says where each version came from", () => {
    const base = {
      revision: 1,
      publishedBy: null,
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
