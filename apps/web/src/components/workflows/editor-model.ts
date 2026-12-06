import type { PublishSummaryData } from "@comp/ui/patterns/workflow/publish-dialog";
import { runWord } from "@comp/ui/patterns/workflow/run-state";
import { firstErrorLine } from "@comp/ui/patterns/workflow/step-error";
import type { StepItemView } from "@comp/ui/patterns/workflow/step-detail";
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
} from "@comp/ui/patterns/workflow/types";
import type { WorkflowVersionItem } from "@comp/ui/patterns/workflow/versions-sheet";
import type { JsonObject, JsonValue } from "@comp/workflows/json";
import { Option, Schema } from "effect";
import type { WorkflowGraph } from "@comp/core/api";
import type {
  WorkflowProblemRow,
  WorkflowRow,
  WorkflowRunItemRow,
  WorkflowRunRow,
  WorkflowVersionRow,
} from "../../lib/synced-workflows.ts";
import type { CheckId } from "@comp/workflows/checks";
import { checkOf, triggerWords, type WorkflowStatusKey } from "../../lib/workflow-runs.ts";
import type { WorkflowDetail } from "../../lib/workflows.ts";

/**
 * The editor's view model (spec 8.2 to 8.7): pure functions from the workflow's synced row, its
 * versions, runs and the run on screen to what the header, the logs, the detail panel and the
 * dialogs show.
 */

// ---------------------------------------------------------------------------------------------
// The workflow

/** One workflow as the editor shows it: the synced row, plus what only the API works out. */
export interface EditorWorkflow {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** `draft`, `active`, `paused` or `archived`. */
  readonly status: string;
  readonly suspendedReason: string | null;
  readonly system: boolean;
  readonly presetKey: string | null;
  readonly presetVersion: number | null;
  readonly customized: boolean;
  /** Null until the workflow is first published. */
  readonly activeVersionId: string | null;
  /** The active version's revision; null before the first publish or while versions sync. */
  readonly activeRevision: number | null;
  readonly draftDiffers: boolean;
  /** The synced `draft_revision` the graph is at; 0 while the row has none (ADR 0042). */
  readonly draftRevision: number;
  readonly definition: WorkflowGraph;
  readonly problems: readonly WorkflowProblemRow[];
  /** From the detail read: whether the member may change it. */
  readonly canEdit: boolean;
  /** From the detail read: a newer preset version a changed system workflow could take. */
  readonly presetUpdate: number | null;
  /**
   * The system check this workflow is (ADR 0057), or null: its built-in step is locked, it never
   * runs by hand or archives, and owners and admins may only add steps after it, pause, resume
   * and reset it.
   */
  readonly check: CheckId | null;
}

/** The detail read's part the editor still needs: what never syncs, and a fallback draft. */
export type EditorDetail = Pick<
  WorkflowDetail,
  "canEdit" | "presetUpdate" | "definition" | "problems" | "draftDiffers"
>;

/**
 * The editor's workflow from its synced row and versions. `canEdit` and `presetUpdate` come from
 * the detail read. A row at revision 0 has no derived draft yet (the API derives it at start), so
 * the detail read's draft stands in until the row has one.
 */
export function editorWorkflow(
  row: WorkflowRow,
  versions: readonly Pick<WorkflowVersionRow, "id" | "revision">[],
  detail: EditorDetail,
): EditorWorkflow {
  const derived = row.draft_revision > 0;
  const active = versions.find((version) => version.id === row.active_version_id);

  return {
    id: row.id,
    name: row.name,
    description: row.description,
    status: row.status,
    suspendedReason: row.suspended_reason,
    system: row.owner_kind === "system",
    presetKey: row.preset_key,
    presetVersion: row.preset_version,
    customized: row.customized_at !== null,
    activeVersionId: row.active_version_id,
    activeRevision: row.active_version_id === null ? null : (active?.revision ?? null),
    draftDiffers: derived ? row.draft_differs : detail.draftDiffers,
    draftRevision: row.draft_revision,
    definition: derived ? row.draft_graph : detail.definition,
    problems: derived ? row.draft_problems : detail.problems,
    canEdit: detail.canEdit,
    presetUpdate: detail.presetUpdate,
    check: checkOf(row),
  };
}

/**
 * The chat pane's mode (spec 10.5): members see a system workflow read-only; owners and admins
 * add steps after a check's built-in step; any other workflow is written in full.
 */
export type ChatMode = "write" | "add-after-check" | "read-only";

export function chatMode(workflow: Pick<EditorWorkflow, "canEdit" | "check">): ChatMode {
  if (!workflow.canEdit) return "read-only";

  return workflow.check === null ? "write" : "add-after-check";
}

/** Whether the `…` menu offers Reset to default: a changed check, for owners and admins. */
export function canResetCheck(
  workflow: Pick<EditorWorkflow, "check" | "canEdit" | "customized">,
): boolean {
  return workflow.check !== null && workflow.canEdit && workflow.customized;
}

// ---------------------------------------------------------------------------------------------
// Header

/** Publish has three states (spec 8.2): never published, a draft that differs, or published. */
export type PublishState = "new" | "changes" | "published";

export function publishState(
  workflow: Pick<EditorWorkflow, "activeVersionId" | "draftDiffers">,
): PublishState {
  if (workflow.activeVersionId === null) return "new";

  return workflow.draftDiffers ? "changes" : "published";
}

/** Each state's label, and the short label that narrow headers show. */
export const PUBLISH_LABELS: Readonly<Record<PublishState, { label: string; short: string }>> = {
  new: { label: "Publish workflow", short: "Publish" },
  changes: { label: "Publish changes", short: "Publish" },
  published: { label: "Published", short: "Published" },
};

/** A kind of record a manual field can name; Run now shows a picker for it. */
export type RecordKind = "company" | "contact" | "deal" | "field";

/** One field a manual run asks for (spec 4.5). */
export interface ManualField {
  readonly name: string;
  /** What the form shows: "Company" for `company_id`. */
  readonly label: string;
  readonly type: "string" | "number" | "boolean";
  readonly description: string;
  readonly required: boolean;
  /** The record whose ID the field holds; null for plain text. */
  readonly record: RecordKind | null;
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
  subject: Schema.optional(
    Schema.NullOr(Schema.Struct({ kind: Schema.String, from: Schema.String })),
  ),
});

const decodeManual = Schema.decodeUnknownOption(ManualFields);

const RECORD_KINDS: readonly RecordKind[] = ["company", "contact", "deal", "field"];

const isRecordKind = (kind: string): kind is RecordKind =>
  RECORD_KINDS.some((each) => each === kind);

/** The record a field holds: the run's subject, else a name such as `company_id`. */
export function recordKindOf(
  name: string,
  subject: { readonly kind: string; readonly from: string } | null | undefined,
): RecordKind | null {
  if (subject?.from === name && isRecordKind(subject.kind)) return subject.kind;

  const kind = /^(company|contact|deal|field)_id$/.exec(name)?.[1];

  return kind && isRecordKind(kind) ? kind : null;
}

/** A field name in words: `company_id` is "Company", `refill` is "Refill". */
export function manualLabel(name: string): string {
  const words = name.replace(/_id$/, "").split("_").filter(Boolean).join(" ");

  return words ? words.charAt(0).toUpperCase() + words.slice(1) : name;
}

/** The fields Run now asks for before a manual run; empty when it asks for nothing. */
export function manualFields(definition: Pick<WorkflowGraph, "manual">): readonly ManualField[] {
  return Option.match(decodeManual(definition.manual), {
    onNone: () => [],
    onSome: (config) =>
      config.input.map((field) => ({
        ...field,
        label: manualLabel(field.name),
        record: field.type === "string" ? recordKindOf(field.name, config.subject) : null,
      })),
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
  workflow: Pick<EditorWorkflow, "status" | "activeVersionId" | "system" | "presetKey">,
  live: boolean,
): string | null {
  // A check runs only on its own starts; the API refuses a manual run (`not_runnable`, ADR 0057).
  if (checkOf(workflow)) return "Comp AI starts this check on its own. It can't run by hand.";

  if (workflow.status === "archived") return "Archived workflows do not run.";

  if (workflow.activeVersionId === null) return "Publish the workflow before you run it.";

  if (live) return "A run is already going. Wait for it to end.";

  return null;
}

export type StatusAction = "pause" | "resume" | "archive";

/**
 * The `…` menu's status actions for a workflow's status. A check pauses and resumes, and is never
 * archived (spec 10.5).
 */
export function statusActions(status: WorkflowStatusKey, check: boolean = false): StatusAction[] {
  if (check) return statusActions(status).filter((action) => action !== "archive");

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
  workflow: Pick<EditorWorkflow, "system" | "presetUpdate">,
): { lead: string; detail: string } | null {
  if (!workflow.system || workflow.presetUpdate === null) return null;

  return {
    lead: `Version ${workflow.presetUpdate} of this system workflow is available.`,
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

        if (step?.state === "waiting" && step.waitingFor) row.note = step.waitingFor.word;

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

/**
 * An `each` step's batches from the run's synced batches: one row per batch ("Batch 2 · 10
 * records"), in batch order, and the records the batches could not find (the fill's "Not found"
 * group, spec 9.1).
 */
export interface StepItems {
  readonly items: StepItemView[];
  readonly notFound: string[];
}

export function stepItems(
  rows: readonly Pick<WorkflowRunItemRow, "node_key" | "index" | "status" | "items" | "output">[],
  stepKey: string,
): StepItems {
  const batches = rows
    .filter((row) => row.node_key === stepKey)
    .toSorted((a, b) => a.index - b.index);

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
  workflow: Pick<EditorWorkflow, "problems" | "definition" | "check">,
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
    blockers: workflow.problems.map((problem) => problem.message),
    startsWhen: triggerWords(workflow.definition.triggers, {
      manual: workflow.definition.manual !== null,
      check: workflow.check,
    }),
    steps: view.nodes.map((node) => node.name || node.key),
    writes: [...writes],
    apps: [...apps.values()],
  };
}

/** One version as the sheet lists it. */
export interface VersionEntry {
  readonly id: string;
  readonly revision: number;
  /** `member`, `preset` or `preset_reset`. */
  readonly source: string;
  readonly publishedByName: string | null;
  readonly note: string | null;
  readonly createdAt: string;
  readonly active: boolean;
}

/**
 * A workflow's published versions from the synced rows, newest first: previews are left out, the
 * active one is the workflow's `active_version_id`, and each publisher's name comes from the
 * workspace's members (null for one who left, or for a preset).
 */
export function versionEntries(
  rows: readonly WorkflowVersionRow[],
  workflow: Pick<WorkflowRow, "id" | "active_version_id">,
  nameOf: (userId: string) => string | null,
): VersionEntry[] {
  return rows
    .filter((row) => row.workflow_id === workflow.id && row.source !== "preview")
    .toSorted((a, b) => b.revision - a.revision)
    .map((row) => ({
      id: row.id,
      revision: row.revision,
      source: row.source,
      publishedByName: row.published_by === null ? null : nameOf(row.published_by),
      note: row.note,
      createdAt: row.created_at,
      active: row.id === workflow.active_version_id,
    }));
}

/** Where a version came from, in words. */
export function versionSource(version: Pick<VersionEntry, "source" | "publishedByName">): string {
  switch (version.source) {
    case "preset":
      return "Preset";
    case "preset_reset":
      return "Reset to the preset";
    default:
      return version.publishedByName ? `Published by ${version.publishedByName}` : "Published";
  }
}

/** The versions sheet's rows, in the order given (newest first). */
export function versionItems(versions: readonly VersionEntry[]): WorkflowVersionItem[] {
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
