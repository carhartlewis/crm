import type { WorkflowGraph } from "@comp/core/api";
import { stepErrorCode } from "@comp/ui/patterns/workflow/step-error";
import { SCHEDULE_COPY, scheduleLabel } from "@comp/ui/patterns/workflow/schedule-label";
import {
  STEP_KINDS,
  type AppRef,
  type ItemProgress,
  type NodeRunState,
  type RunView,
  type StepGrant,
  type StepKind,
  type StepRunView,
  type TriggerView,
  type WorkflowStepView,
  type WorkflowView,
} from "@comp/ui/patterns/workflow/types";
import { EVENT_LABELS, isEventType } from "@comp/workflows/events";
import { Option, Schema } from "effect";
import type {
  WorkflowRunRow,
  WorkflowRunStepRow,
  WorkflowStepItemRow,
  WorkflowStepRunRow,
  WorkflowTriggerRow,
} from "./synced-workflows.ts";

/**
 * The workflow view model (spec 8.1, 8.3, 8.8): pure functions from synced rows and API answers
 * to the `@comp/ui` workflow types and words. No TanStack DB here (the row types are type-only),
 * so list cells and the editor can import it freely.
 */

// ---------------------------------------------------------------------------------------------
// Triggers

/** One way a workflow starts, read from a definition's trigger or a synced trigger row. */
export type TriggerInput =
  | { readonly type: "event"; readonly event: string; readonly enabled: boolean }
  | {
      readonly type: "schedule";
      readonly cron?: string;
      readonly every?: "hour" | "day" | "week";
      readonly timezone: string;
      readonly enabled: boolean;
    };

const ScheduleBody = Schema.Struct({
  cron: Schema.optional(Schema.String),
  every: Schema.optional(Schema.Literals(["hour", "day", "week"])),
  timezone: Schema.String,
});

const Enabled = Schema.optional(Schema.Boolean);

/** A definition's trigger, or a synced row (whose `config` holds the event or the schedule). */
const AnyTrigger = Schema.Union([
  Schema.Struct({ type: Schema.Literal("event"), event: Schema.String, enabled: Enabled }),
  Schema.Struct({ type: Schema.Literal("schedule"), schedule: ScheduleBody, enabled: Enabled }),
  Schema.Struct({
    type: Schema.Literal("event"),
    config: Schema.Struct({ event: Schema.String }),
    enabled: Enabled,
  }),
  Schema.Struct({ type: Schema.Literal("schedule"), config: ScheduleBody, enabled: Enabled }),
]);

const decodeTrigger = Schema.decodeUnknownOption(AnyTrigger);

/** A trigger as stored: a definition's (`WorkflowGraph.triggers`) or a synced row. */
export type TriggerSource =
  | WorkflowGraph["triggers"][number]
  | Pick<WorkflowTriggerRow, "type" | "config" | "enabled">;

/**
 * A trigger from a definition's `{ type, event | schedule, enabled }` or a synced row's
 * `{ type, config, enabled }`. Null for anything it cannot read, or a schedule with neither a
 * cron expression nor a cadence.
 */
export function readTrigger(source: TriggerSource): TriggerInput | null {
  return Option.match(decodeTrigger(source), {
    onNone: () => null,
    onSome: (trigger): TriggerInput | null => {
      const enabled = trigger.enabled !== false;

      if (trigger.type === "event")
        return {
          type: "event",
          event: "event" in trigger ? trigger.event : trigger.config.event,
          enabled,
        };

      const body = "schedule" in trigger ? trigger.schedule : trigger.config;

      if (body.cron) return { type: "schedule", cron: body.cron, timezone: body.timezone, enabled };

      return body.every
        ? { type: "schedule", every: body.every, timezone: body.timezone, enabled }
        : null;
    },
  });
}

/** The manual line: every published workflow can run by hand. */
export const MANUAL_SENTENCE = "When someone presses Run";

/** "When a company is created", "Every Monday at 9:00 Europe/London", "Every day". */
export function triggerSentence(trigger: TriggerInput): string {
  if (trigger.type === "event")
    return isEventType(trigger.event) ? EVENT_LABELS[trigger.event] : `When ${trigger.event}`;

  return scheduleLabel(trigger.cron ?? "", trigger.timezone, SCHEDULE_COPY, trigger.every);
}

/**
 * The words for how a workflow starts, enabled triggers only. The manual line comes last when the
 * workflow declares a manual input, or when nothing else starts it.
 */
export function triggerWords(
  triggers: readonly TriggerSource[],
  options: { readonly manual?: boolean } = {},
): string[] {
  const words = triggers.flatMap((source) => {
    const trigger = readTrigger(source);

    return trigger?.enabled ? [triggerSentence(trigger)] : [];
  });

  return options.manual === true || words.length === 0 ? [...words, MANUAL_SENTENCE] : words;
}

const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/**
 * "Next: Mon 09:00" in the member's time zone (or `timeZone`), or "Next: 28 Nov, 09:00" when the
 * run is more than six days away.
 */
export function nextRunWords(iso: string, now: number, timeZone?: string): string {
  const at = new Date(iso);

  if (Number.isNaN(at.getTime())) return "";

  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);

  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? "";

  const time = `${part("hour")}:${part("minute")}`;
  const soon = at.getTime() - now < 6 * 86_400_000;
  const day = SHORT_DAYS.find((name) => name === part("weekday")) ?? part("weekday");

  return soon ? `Next: ${day} ${time}` : `Next: ${part("day")} ${part("month")}, ${time}`;
}

/**
 * The trigger capsule's lines (spec 8.3): one per enabled trigger, a "Next" line for a schedule
 * whose synced row has a next run, and the manual line.
 */
export function triggerViews(
  graph: Pick<WorkflowGraph, "triggers" | "manual">,
  rows: readonly Pick<WorkflowTriggerRow, "type" | "config" | "enabled" | "next_run_at">[] = [],
  now = 0,
  timeZone?: string,
): TriggerView[] {
  const views: TriggerView[] = [];

  for (const raw of graph.triggers) {
    const trigger = readTrigger(raw);

    if (!trigger?.enabled) continue;

    const sentence = triggerSentence(trigger);

    if (trigger.type === "event") {
      views.push({ kind: "event", sentence });

      continue;
    }

    const row = rows.find((candidate) => {
      const read = readTrigger(candidate);

      return (
        candidate.enabled &&
        read?.type === "schedule" &&
        read.cron === trigger.cron &&
        read.every === trigger.every &&
        read.timezone === trigger.timezone
      );
    });

    const next = row?.next_run_at ? nextRunWords(row.next_run_at, now, timeZone) : "";

    views.push(next ? { kind: "schedule", sentence, next } : { kind: "schedule", sentence });
  }

  if (graph.manual !== null || views.length === 0)
    views.push({ kind: "manual", sentence: MANUAL_SENTENCE });

  return views;
}

/** The soonest next run of a workflow's enabled schedules, or null. Only an active workflow runs. */
export function nextRun(
  workflow: {
    readonly id: string;
    readonly status: string;
    readonly suspended_reason: string | null;
  },
  rows: readonly Pick<WorkflowTriggerRow, "workflow_id" | "enabled" | "next_run_at">[],
): string | null {
  if (workflow.status !== "active" || workflow.suspended_reason !== null) return null;

  const times = rows
    .flatMap((row) =>
      row.workflow_id === workflow.id && row.enabled && row.next_run_at ? [row.next_run_at] : [],
    )
    .toSorted();

  return times[0] ?? null;
}

// ---------------------------------------------------------------------------------------------
// Workflow status

export type WorkflowStatusKey = "draft" | "active" | "paused" | "archived" | "suspended";

export const WORKFLOW_STATUS_WORDS: Readonly<Record<WorkflowStatusKey, string>> = {
  draft: "Draft",
  active: "Active",
  paused: "Paused",
  archived: "Archived",
  suspended: "Suspended",
};

/** Why a workflow is suspended, in words. */
export const SUSPENDED_WORDS = {
  repeated_failures: "Suspended after repeated failures",
  publisher_left: "Suspended: the member who published it left",
} as const satisfies Readonly<Record<string, string>>;

/** A workflow's status as the header and the list show it. */
export interface WorkflowStatus {
  readonly key: WorkflowStatusKey;
  readonly word: string;
}

/** The header's and the list's status (spec 8.2). Archived wins over a suspension. */
export function workflowStatus(workflow: {
  readonly status: string;
  readonly suspended_reason?: string | null;
  readonly suspendedReason?: string | null;
}): WorkflowStatus {
  const suspended = (workflow.suspended_reason ?? workflow.suspendedReason ?? null) !== null;

  const key: WorkflowStatusKey =
    workflow.status === "archived"
      ? "archived"
      : suspended
        ? "suspended"
        : workflow.status === "active" || workflow.status === "paused"
          ? workflow.status
          : "draft";

  return { key, word: WORKFLOW_STATUS_WORDS[key] };
}

// ---------------------------------------------------------------------------------------------
// Run states (the keys of `RUN_STATE` in `@comp/ui/patterns/workflow/run-state`)

/** What a step is, for its run state: an agent step works, an `each` step counts batches. */
export type StepTraits = Pick<GraphNode, "agent" | "each">;

const OUTCOME_UNKNOWN = /\[outcome_unknown\] /;

const errorState = (error: string | null): NodeRunState =>
  error !== null && (stepErrorCode(error) === "outcome_unknown" || OUTCOME_UNKNOWN.test(error))
    ? "outcome_unknown"
    : "failed";

/**
 * One step's state. A step that has no row yet (or is `pending`) is Queued while its run is
 * queued, Canceled when the run was canceled, and otherwise Not run.
 */
export function stepRunState(
  step: Pick<WorkflowStepRunRow, "status" | "error"> | undefined,
  traits: StepTraits | undefined,
  runStatus: string,
): NodeRunState {
  const status = step?.status ?? "pending";

  switch (status) {
    case "running":
    case "waiting": {
      if (traits?.agent) return "agent_working";

      if (traits?.each) return "each_running";

      return status === "running" ? "running" : "waiting";
    }

    case "succeeded":
      return "succeeded";
    case "skipped":
      return "skipped";
    case "failed":
      return errorState(step?.error ?? null);
    default:
      if (runStatus === "queued") return "queued";

      return runStatus === "canceled" ? "canceled" : "not_run";
  }
}

/**
 * A run's state. A succeeded run with a skip reason is Skipped. A waiting run shows what it waits
 * on: an agent at work, batches, or a `comp.wait`.
 */
export function runState(
  run: Pick<WorkflowRunRow, "status" | "error" | "skipped_reason">,
  steps: readonly NodeRunState[] = [],
): NodeRunState {
  switch (run.status) {
    case "queued":
      return "queued";
    case "running":
    case "waiting": {
      if (steps.includes("agent_working")) return "agent_working";

      if (steps.includes("each_running")) return "each_running";

      return run.status === "waiting" && !steps.includes("running") ? "waiting" : "running";
    }

    case "succeeded":
      return run.skipped_reason ? "skipped" : "succeeded";
    case "failed":
      return errorState(run.error);
    case "canceled":
      return "canceled";
    default:
      return "not_run";
  }
}

/** How many batches of one `each` step have ended. */
export function itemProgress(items: readonly Pick<WorkflowStepItemRow, "status">[]): ItemProgress {
  return {
    succeeded: items.filter((item) => item.status === "succeeded").length,
    failed: items.filter((item) => item.status === "failed").length,
    total: items.length,
  };
}

/** "Queued · #2": the run's place among its workflow's queued runs, oldest first, from 1. */
export function queuePosition(
  runs: readonly Pick<WorkflowRunRow, "id" | "workflow_id" | "status" | "created_at">[],
  runId: string,
): number | undefined {
  const run = runs.find((candidate) => candidate.id === runId);

  if (run?.status !== "queued") return undefined;

  const queued = runs
    .filter(
      (candidate) => candidate.workflow_id === run.workflow_id && candidate.status === "queued",
    )
    .toSorted((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));

  return queued.findIndex((candidate) => candidate.id === runId) + 1;
}

// ---------------------------------------------------------------------------------------------
// Views

/** How a CRM tool grant reads when the caller has no tool list: by its name. */
export function compToolAccess(tool: string): "read" | "write" {
  return /^(get|list|search|find|read|count|lookup)_/.test(tool) ? "read" : "write";
}

export interface WorkflowViewOptions {
  /** A connected app by its connection id, for its name and logo. */
  readonly app?: (connectionId: string) => AppRef | undefined;
  /** A CRM tool's access from the tool list; defaults to `compToolAccess`. */
  readonly toolAccess?: (tool: string) => "read" | "write";
  /** The synced trigger rows of this workflow, for the "Next" line. */
  readonly triggerRows?: readonly Pick<
    WorkflowTriggerRow,
    "type" | "config" | "enabled" | "next_run_at"
  >[];
  readonly now?: number;
  readonly timeZone?: string;
}

type GraphNode = WorkflowGraph["nodes"][number];

const stepKind = (kind: string): StepKind =>
  STEP_KINDS.find((known) => known === kind) ?? "process";

function grantsOf(node: GraphNode, options: WorkflowViewOptions): StepGrant[] {
  return node.tools.flatMap((grant): StepGrant[] => {
    if (grant.kind === "comp" && grant.tool) {
      const access = (options.toolAccess ?? compToolAccess)(grant.tool);

      return [{ name: grant.tool, access }];
    }

    if (grant.kind === "app" && grant.connectionId) {
      const app = options.app?.(grant.connectionId) ?? { name: grant.connectionId };

      return [{ name: app.name, access: grant.access === "write" ? "write" : "read", app }];
    }

    return [];
  });
}

function stepView(node: GraphNode, options: WorkflowViewOptions): WorkflowStepView {
  return {
    key: node.key,
    name: node.name,
    label: node.label,
    kind: stepKind(node.kind),
    each: node.each ? { batch: node.each.batch } : null,
    inputs: node.inputs,
    outputs: node.outputs,
    grants: grantsOf(node, options),
    agent: node.agent
      ? {
          skill: node.agent.skill,
          permissionMode: node.agent.permissionMode === "manual" ? "manual" : "auto",
          returns: node.agent.returns,
        }
      : null,
    hasCode: node.hasCode,
  };
}

/** The canvas's graph from the synced draft (`draft_graph`) or a version. */
export function workflowView(
  graph: WorkflowGraph,
  options: WorkflowViewOptions = {},
): WorkflowView {
  return {
    nodes: graph.nodes.map((node) => stepView(node, options)),
    edges: graph.edges.map((edge) => ({ from: edge.from, to: edge.to })),
    triggers: triggerViews(graph, options.triggerRows, options.now, options.timeZone),
  };
}

/** A preview's recorded writes: `[{ tool, connectionId?, input, summary? }]`. */
const WouldDoCall = Schema.Struct({
  tool: Schema.optional(Schema.String),
  summary: Schema.optional(Schema.String),
});

const decodeWouldDo = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown));

const decodeWouldDoCall = Schema.decodeUnknownOption(WouldDoCall);

/** A step's synced `would_do`. */
export type WouldDoSource = WorkflowStepRunRow["would_do"] | null | undefined;

/** A preview's writes in words: each call's summary, or its tool's name. */
export function wouldDoLines(source: WouldDoSource): string[] | undefined {
  const calls = Option.getOrElse(decodeWouldDo(source), () => []);

  const lines = calls.flatMap((entry) =>
    Option.match(decodeWouldDoCall(entry), {
      onNone: () => [],
      onSome: (call) => {
        const line = call.summary ?? call.tool;

        return line ? [line] : [];
      },
    }),
  );

  return lines.length === 0 ? undefined : lines;
}

const json = (value: WorkflowRunStepRow["output"] | undefined) =>
  value === null || value === undefined ? undefined : JSON.stringify(value, null, 2);

/**
 * A step row from the workspace-wide shape, or from the run's own shape
 * (`workflowRunStepsCollection`), which adds the output and the log.
 */
export type RunStepSource = WorkflowStepRunRow &
  Partial<Pick<WorkflowRunStepRow, "output" | "log">>;

export interface RunViewInput {
  readonly run: WorkflowRunRow;
  /** This run's synced step rows. */
  readonly steps: readonly RunStepSource[];
  /** This run's synced batches. */
  readonly items?: readonly WorkflowStepItemRow[];
  /** The graph the run follows, for which steps are agent or `each` steps. */
  readonly nodes: readonly Pick<GraphNode, "key" | "agent" | "each">[];
  /** Every synced run of the workspace, for the queue position. */
  readonly runs?: readonly WorkflowRunRow[];
}

/** One run as the canvas, logs and timeline read it, each step by its key. */
export function runView(input: RunViewInput): RunView {
  const { run } = input;
  const items = input.items ?? [];

  const keys = new Set([
    ...input.nodes.map((node) => node.key),
    ...input.steps.map((step) => step.node_key),
  ]);

  const position = input.runs ? queuePosition(input.runs, run.id) : undefined;

  const steps: Record<string, StepRunView> = {};

  for (const key of keys) {
    const row = input.steps.find((step) => step.node_key === key);
    const node = input.nodes.find((candidate) => candidate.key === key);
    const state = stepRunState(row, node, run.status);
    const stepItems = items.filter((item) => item.node_key === key);
    const error = row?.error ?? undefined;
    const wouldDo = wouldDoLines(row?.would_do);
    const output = json(row?.output);
    const resumesAt = row?.resume_at ?? null;

    const view: StepRunView = {
      state,
      startedAt: row?.started_at ?? null,
      finishedAt: row?.finished_at ?? null,
    };

    if (state === "queued" && position) view.queuePosition = position;

    if (resumesAt) view.resumesAt = resumesAt;

    if (error) view.error = error;

    if (node?.each || stepItems.length > 0) view.items = itemProgress(stepItems);

    if (output) view.output = output;

    if (wouldDo) view.wouldDo = wouldDo;

    if (row?.log) view.log = row.log;

    steps[key] = view;
  }

  return {
    id: run.id,
    state: runState(
      run,
      Object.values(steps).map((step) => step.state),
    ),
    preview: run.trigger_type === "preview",
    queuedAt: run.created_at,
    startedAt: run.started_at,
    finishedAt: run.finished_at,
    queue: null,
    steps,
  };
}

// ---------------------------------------------------------------------------------------------
// The list's columns

const ENDED = new Set(["succeeded", "failed", "canceled"]);

/** A workflow's newest run that is not a preview, or undefined. */
export function lastRun<
  R extends Pick<WorkflowRunRow, "workflow_id" | "trigger_type" | "created_at">,
>(runs: readonly R[], workflowId: string): R | undefined {
  let newest: R | undefined;

  for (const run of runs) {
    if (run.workflow_id !== workflowId || run.trigger_type === "preview") continue;

    if (!newest || run.created_at > newest.created_at) newest = run;
  }

  return newest;
}

/** The live run of a workflow (queued, running or waiting), for "Run now" and its tooltip. */
export function liveRun<R extends Pick<WorkflowRunRow, "workflow_id" | "status" | "trigger_type">>(
  runs: readonly R[],
  workflowId: string,
  options: { readonly previews?: boolean } = {},
): R | undefined {
  return runs.find(
    (run) =>
      run.workflow_id === workflowId &&
      !ENDED.has(run.status) &&
      (options.previews === true || run.trigger_type !== "preview"),
  );
}

const WEEK_MS = 7 * 86_400_000;

/** Failed runs per workflow in the last 7 days (previews do not count). */
export function failuresByWorkflow(
  runs: readonly Pick<WorkflowRunRow, "workflow_id" | "status" | "trigger_type" | "created_at">[],
  now: number,
  windowMs = WEEK_MS,
): ReadonlyMap<string, number> {
  const since = now - windowMs;
  const counts = new Map<string, number>();

  for (const run of runs) {
    if (run.status !== "failed" || run.trigger_type === "preview") continue;

    if (Date.parse(run.created_at) < since) continue;

    counts.set(run.workflow_id, (counts.get(run.workflow_id) ?? 0) + 1);
  }

  return counts;
}

/**
 * The "Fill the rest" status of one field (spec 9.1): its newest fill run and that run's batch
 * progress, or null when it was never filled. Fill runs name the field as their subject.
 */
export function fieldFill(
  runs: readonly WorkflowRunRow[],
  items: readonly Pick<WorkflowStepItemRow, "run_id" | "status">[],
  fieldId: string,
): {
  readonly run: WorkflowRunRow;
  readonly live: boolean;
  readonly progress: ItemProgress;
} | null {
  let newest: WorkflowRunRow | undefined;

  for (const run of runs) {
    if (run.subject_kind !== "field" || run.subject_id !== fieldId) continue;

    if (run.trigger_type === "preview") continue;

    if (!newest || run.created_at > newest.created_at) newest = run;
  }

  if (!newest) return null;

  const runId = newest.id;

  return {
    run: newest,
    live: !ENDED.has(newest.status),
    progress: itemProgress(items.filter((item) => item.run_id === runId)),
  };
}

/** One run in a record's Workflow runs list. */
export interface SubjectRun {
  readonly run: WorkflowRunRow;
  readonly workflowName: string;
}

/**
 * A record's workflow runs from the synced runs, newest first (the record menu's Workflow runs,
 * spec 8.9): runs whose subject is the record, without previews, each with its workflow's name.
 */
export function subjectRuns(
  runs: readonly WorkflowRunRow[],
  workflows: readonly { readonly id: string; readonly name: string }[],
  kind: string,
  subjectId: string,
): SubjectRun[] {
  const names = new Map(workflows.map((workflow) => [workflow.id, workflow.name]));

  return runs
    .filter(
      (run) =>
        run.subject_kind === kind && run.subject_id === subjectId && run.trigger_type !== "preview",
    )
    .toSorted((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))
    .map((run) => ({ run, workflowName: names.get(run.workflow_id) || "Untitled workflow" }));
}
