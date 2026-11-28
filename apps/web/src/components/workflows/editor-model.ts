import type { PublishSummaryData } from "@crm/ui/patterns/workflow/publish-dialog";
import { runWord } from "@crm/ui/patterns/workflow/run-state";
import { firstErrorLine } from "@crm/ui/patterns/workflow/step-error";
import type { StepItemView } from "@crm/ui/patterns/workflow/step-detail";
import {
  type AppRef,
  type NodeRunState,
  type RunView,
  TRIGGER_ID,
  type WorkflowLogEntry,
  type WorkflowRunOption,
  type WorkflowRunTimeline,
  type WorkflowTimelineRow,
  type WorkflowStepView,
  type WorkflowView,
} from "@crm/ui/patterns/workflow/types";
import type { WorkflowVersionItem } from "@crm/ui/patterns/workflow/versions-sheet";
import type { JsonObject, JsonValue } from "@crm/workflows/json";
import { Option, Schema } from "effect";
import type { WorkflowRunRow } from "../../lib/synced-workflows.ts";
import { triggerWords, type WorkflowStatusKey } from "../../lib/workflow-runs.ts";
import type {
  WorkflowDetail,
  WorkflowRunDetail,
  WorkflowVersionSummary,
} from "../../lib/workflows.ts";

/**
 * The editor's view model (spec 8.2 to 8.7): pure functions from the workflow's detail, its synced
 * runs and the opened run to what the header, the logs, the detail panel and the dialogs show.
 */

// ---------------------------------------------------------------------------------------------
// Header

/** Publish has three states (spec 8.2): never published, a draft that differs, or published. */
export type PublishState = "new" | "changes" | "published";

export function publishState(
  detail: Pick<WorkflowDetail, "activeRevision" | "draftDiffers">,
): PublishState {
  if (detail.activeRevision === null) return "new";

  return detail.draftDiffers ? "changes" : "published";
}

/** Each state's label, and the short label that narrow headers show. */
export const PUBLISH_LABELS: Readonly<Record<PublishState, { label: string; short: string }>> = {
  new: { label: "Publish workflow", short: "Publish" },
  changes: { label: "Publish changes", short: "Publish" },
  published: { label: "Published", short: "Published" },
};

/** One field a manual run asks for (spec 4.5). */
export interface ManualField {
  readonly name: string;
  readonly type: "string" | "number" | "boolean";
  readonly description: string;
  readonly required: boolean;
}

const ManualFields = Schema.Struct({
  input: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      type: Schema.Literals(["string", "number", "boolean"]),
      description: Schema.String,
      required: Schema.Boolean,
    }),
  ),
});

const decodeManual = Schema.decodeUnknownOption(ManualFields);

/** The fields Run now asks for before a manual run; empty when it asks for nothing. */
export function manualFields(
  definition: Pick<WorkflowDetail["definition"], "manual">,
): readonly ManualField[] {
  return Option.match(decodeManual(definition.manual), {
    onNone: () => [],
    onSome: (config) => config.input,
  });
}

/** What the Run form holds for each field: text for strings and numbers, "true" or "" for a box. */
export type ManualValues = Record<string, string>;

export function manualDefaults(fields: readonly ManualField[]): ManualValues {
  return Object.fromEntries(fields.map((field) => [field.name, ""]));
}

/** Why a field's value cannot start the run, or undefined when it can. */
export function manualFieldError(field: ManualField, value: string): string | undefined {
  if (field.type === "boolean") return undefined;

  const text = value.trim();

  if (text === "") return field.required ? "Enter a value." : undefined;

  if (field.type === "number" && !Number.isFinite(Number(text))) return "Enter a number.";

  return undefined;
}

/** One field's value in the run's input, or none for an empty optional field. */
function manualEntry(field: ManualField, values: ManualValues): [string, JsonValue][] {
  const text = (values[field.name] ?? "").trim();

  if (field.type === "boolean") return [[field.name, text === "true"]];

  if (text === "") return [];

  return [[field.name, field.type === "number" ? Number(text) : text]];
}

/** The run's input from the form: typed values, with empty optional fields left out. */
export function manualInput(fields: readonly ManualField[], values: ManualValues): JsonObject {
  return Object.fromEntries(fields.flatMap((field) => manualEntry(field, values)));
}

/**
 * Why Run now is off, or null when it can run. Its label never changes; the tooltip says why
 * (spec 8.2). A workflow with manual input can run: Run now asks for it first (spec 4.5).
 */
export function runNowBlock(
  detail: Pick<WorkflowDetail, "status" | "activeRevision">,
  live: boolean,
): string | null {
  if (detail.status === "archived") return "Archived workflows do not run.";

  if (detail.activeRevision === null) return "Publish the workflow before you run it.";

  if (live) return "A run is already going. Wait for it to end.";

  return null;
}

export type StatusAction = "pause" | "resume" | "archive";

/** The `…` menu's status actions for a workflow's status. */
export function statusActions(status: WorkflowStatusKey): StatusAction[] {
  switch (status) {
    case "active":
      return ["pause", "archive"];
    case "paused":
    case "suspended":
      return ["resume", "archive"];
    case "draft":
      return ["archive"];
    default:
      return [];
  }
}

/** The preset banner (spec 8.7), when a newer preset version exists. */
export function presetBanner(
  detail: Pick<WorkflowDetail, "system" | "presetUpdate">,
): { lead: string; detail: string } | null {
  if (!detail.system || detail.presetUpdate === null) return null;

  return {
    lead: `Version ${detail.presetUpdate} of this system workflow is available.`,
    detail: "Your copy has changes, so it stays as it is until you reset it.",
  };
}

// ---------------------------------------------------------------------------------------------
// Runs

const TRIGGER_WORDS = new Map([
  ["manual", "Manual"],
  ["preview", "Preview"],
  ["event", "Event"],
  ["schedule", "Schedule"],
]);

/** "Preview · 28 Nov, 09:14": a run in the picker. */
export function runLabel(
  run: Pick<WorkflowRunRow, "trigger_type" | "created_at">,
  timeZone?: string,
): string {
  const at = new Date(run.created_at);
  const word = TRIGGER_WORDS.get(run.trigger_type) ?? "Run";

  if (Number.isNaN(at.getTime())) return word;

  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);

  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? "";

  return `${word} · ${part("day")} ${part("month")}, ${part("hour")}:${part("minute")}`;
}

/** Newest first. */
export function newestFirst<R extends Pick<WorkflowRunRow, "created_at" | "id">>(
  runs: readonly R[],
): R[] {
  return runs.toSorted(
    (a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id),
  );
}

/** The run picker's options, newest first. */
export function runOptions(
  runs: readonly Pick<WorkflowRunRow, "id" | "trigger_type" | "created_at">[],
  timeZone?: string,
): WorkflowRunOption[] {
  return newestFirst(runs).map((run) => ({ id: run.id, label: runLabel(run, timeZone) }));
}

/** The run the canvas shows: the picked one (`?run=`) when it exists, else the newest. */
export function shownRunId(
  runs: readonly Pick<WorkflowRunRow, "id" | "created_at">[],
  picked: string | null,
): string | null {
  if (picked !== null && runs.some((run) => run.id === picked)) return picked;

  return newestFirst(runs)[0]?.id ?? null;
}

const span = (from: string | null, to: string | null) => {
  if (!from || !to) return undefined;

  const ms = Date.parse(to) - Date.parse(from);

  return Number.isNaN(ms) ? undefined : ms;
};

/**
 * The logs list: a "Started" line, then one line per step that has started, in time order. A line
 * holds the step's output, log tail and error to open.
 */
export function logEntries(run: RunView, view: Pick<WorkflowView, "nodes">): WorkflowLogEntry[] {
  const lines: WorkflowLogEntry[] = [];

  if (run.startedAt)
    lines.push({
      id: TRIGGER_ID,
      at: run.startedAt,
      step: "Trigger",
      state: "succeeded",
      message: run.preview ? "The preview started." : "The run started.",
    });

  for (const node of view.nodes) {
    const step = run.steps[node.key];

    if (!step?.startedAt) continue;

    const message = step.error
      ? firstErrorLine(step.error)
      : runWord(step.state, {
          durationMs: span(step.startedAt, step.finishedAt),
          items: step.items,
          queuePosition: step.queuePosition,
        });

    const line: WorkflowLogEntry = {
      id: node.key,
      at: step.finishedAt ?? step.startedAt,
      step: node.name || node.key,
      state: step.state,
      message,
    };

    if (step.input) line.input = step.input;

    if (step.output) line.output = step.output;

    if (step.log) line.log = step.log;

    if (step.error) line.error = step.error;

    lines.push(line);
  }

  return lines.toSorted((a, b) => a.at.localeCompare(b.at));
}

/** The run's waterfall (spec 8.6): the trigger first, then every step of the graph. */
export function runTimeline(run: RunView, view: Pick<WorkflowView, "nodes">): WorkflowRunTimeline {
  const live = run.state === "queued" || isMoving(run.state);

  return {
    queuedAt: run.queuedAt,
    queue: run.queue ?? null,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    running: live,
    rows: [
      {
        id: TRIGGER_ID,
        kind: "trigger",
        name: "Trigger",
        state: run.startedAt ? "succeeded" : "queued",
        startedAt: run.startedAt,
        finishedAt: run.startedAt,
      },
      ...view.nodes.map((node): WorkflowTimelineRow => {
        const step = run.steps[node.key];

        const row: WorkflowTimelineRow = {
          id: node.key,
          kind: "step",
          name: node.name || node.key,
          state: step?.state ?? "not_run",
          startedAt: step?.startedAt ?? null,
          finishedAt: step?.finishedAt ?? null,
        };

        if (step?.error) row.error = step.error;

        return row;
      }),
    ],
  };
}

const MOVING: ReadonlySet<NodeRunState> = new Set([
  "running",
  "agent_working",
  "each_running",
  "waiting",
  "waiting_slot",
]);

const isMoving = (state: NodeRunState) => MOVING.has(state);

// ---------------------------------------------------------------------------------------------
// The detail panel

/** The step the detail shows: a step of the graph, never the trigger. */
export function selectedStep(
  view: Pick<WorkflowView, "nodes">,
  id: string | null,
): WorkflowStepView | undefined {
  if (id === null || id === TRIGGER_ID) return undefined;

  return view.nodes.find((node) => node.key === id);
}

/** A batch's status as a run state. */
export function itemState(status: string): NodeRunState {
  switch (status) {
    case "succeeded":
      return "succeeded";
    case "failed":
      return "failed";
    case "running":
      return "running";
    case "canceled":
      return "canceled";
    case "skipped":
      return "skipped";
    case "pending":
    case "queued":
      return "queued";
    default:
      return "not_run";
  }
}

/** The fill step's `not_found` return: the IDs of a batch's records with no answer. */
const NotFoundOutput = Schema.Struct({ not_found: Schema.Array(Schema.String) });

const decodeNotFound = Schema.decodeUnknownOption(NotFoundOutput);

const decodeBatch = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown));

type OpenedStep = WorkflowRunDetail["steps"][number];

/**
 * An `each` step's batches from the opened run: one row per batch ("Batch 2 · 10 records"), and
 * the records the batches could not find (the fill's "Not found" group, spec 9.1).
 */
export interface StepItems {
  readonly items: StepItemView[];
  readonly notFound: string[];
}

export function stepItems(step: Pick<OpenedStep, "items"> | undefined): StepItems {
  const batches = step?.items ?? [];

  const items = batches.map((batch) => {
    const size = Option.match(decodeBatch(batch.items), {
      onNone: () => null,
      onSome: (records) => records.length,
    });

    const label =
      size === null
        ? `Batch ${batch.index + 1}`
        : `Batch ${batch.index + 1} · ${size} ${size === 1 ? "record" : "records"}`;

    return { index: batch.index, state: itemState(batch.status), label };
  });

  const notFound = batches.flatMap((batch) =>
    Option.match(decodeNotFound(batch.output), {
      onNone: () => [],
      onSome: (output) => [...output.not_found],
    }),
  );

  return { items, notFound: [...new Set(notFound)] };
}

// ---------------------------------------------------------------------------------------------
// Publish and versions

/** The publish dialog's summary (spec 8.7). */
export function publishSummary(
  detail: Pick<WorkflowDetail, "problems" | "definition">,
  view: Pick<WorkflowView, "nodes">,
): PublishSummaryData {
  const writes = new Set<string>();
  const apps = new Map<string, AppRef>();

  for (const node of view.nodes)
    for (const grant of node.grants) {
      if (grant.access === "write") writes.add(grant.name);

      if (grant.app) apps.set(grant.app.name, grant.app);
    }

  return {
    blockers: detail.problems.map((problem) => problem.message),
    startsWhen: triggerWords(detail.definition.triggers, {
      manual: detail.definition.manual !== null,
    }),
    steps: view.nodes.map((node) => node.name || node.key),
    writes: [...writes],
    apps: [...apps.values()],
  };
}

/** Where a version came from, in words. */
export function versionSource(
  version: Pick<WorkflowVersionSummary, "source" | "publishedByName">,
): string {
  switch (version.source) {
    case "preset":
      return "Preset";
    case "preset_reset":
      return "Reset to the preset";
    default:
      return version.publishedByName ? `Published by ${version.publishedByName}` : "Published";
  }
}

/** The versions sheet's rows, newest first as the API sends them. */
export function versionItems(versions: readonly WorkflowVersionSummary[]): WorkflowVersionItem[] {
  return versions.map((version) => {
    const item: WorkflowVersionItem = {
      id: version.id,
      revision: version.revision,
      publishedAt: version.createdAt,
      source: versionSource(version),
      active: version.active,
    };

    if (version.note) item.note = version.note;

    return item;
  });
}
