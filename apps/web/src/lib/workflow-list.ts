import type { NodeRunState } from "@comp/ui/patterns/workflow/types";
import {
  checkOf,
  failuresByWorkflow,
  lastRun,
  liveRun,
  nextRun,
  runState,
  triggerWords,
  type WorkflowStatus,
  workflowStatus,
} from "./workflow-runs.ts";
import type { WorkflowRow, WorkflowRunRow, WorkflowTriggerRow } from "./synced-workflows.ts";

/**
 * The Workflows list (spec 8.8): pure functions from the synced rows to the table's rows, and the
 * links into the editor. No TanStack DB here (the row types are type-only), so it tests without a
 * sync.
 */

/** One row of the Workflows table. */
export interface WorkflowListRow {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** A system workflow (a preset): it shows a System badge. */
  readonly system: boolean;
  /** A system check (ADR 0057): it pauses and resumes, never archives or runs by hand. */
  readonly check: boolean;
  readonly presetKey: string | null;
  readonly status: WorkflowStatus;
  readonly archived: boolean;
  /** How it starts, in words: "When a company is created". */
  readonly triggers: readonly string[];
  /** The newest run that is not a preview, as a state and the time it started. */
  readonly lastRun: { readonly state: NodeRunState; readonly at: string } | null;
  /** The soonest scheduled run, when the workflow is active. */
  readonly nextRunAt: string | null;
  /** Failed runs in the last 7 days, previews left out. */
  readonly failures: number;
  /** A run is queued, running or waiting now. */
  readonly live: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** What a draft that was never published says in the triggers column. */
export const NOT_PUBLISHED = "Not published yet";

/** Builds the table's rows from the synced workflows, triggers and runs. */
export function workflowListRows(input: {
  readonly workflows: readonly WorkflowRow[];
  readonly triggers: readonly WorkflowTriggerRow[];
  readonly runs: readonly WorkflowRunRow[];
  readonly now: number;
}): WorkflowListRow[] {
  const failures = failuresByWorkflow(input.runs, input.now);
  const triggersOf = new Map<string, WorkflowTriggerRow[]>();

  for (const trigger of input.triggers) {
    const list = triggersOf.get(trigger.workflow_id) ?? [];

    list.push(trigger);
    triggersOf.set(trigger.workflow_id, list);
  }

  return input.workflows.map((workflow) => {
    const rows = triggersOf.get(workflow.id) ?? [];
    const last = lastRun(input.runs, workflow.id);
    const check = checkOf(workflow);

    return {
      id: workflow.id,
      name: workflow.name,
      description: workflow.description,
      system: workflow.owner_kind === "system",
      check: check !== null,
      presetKey: workflow.preset_key,
      status: workflowStatus(workflow),
      archived: workflow.status === "archived",
      // Trigger rows exist only for a published version; a draft has none yet. A check's up to 35
      // events read as one line.
      triggers:
        workflow.active_version_id === null ? [NOT_PUBLISHED] : triggerWords(rows, { check }),
      lastRun: last ? { state: runState(last), at: last.created_at } : null,
      nextRunAt: nextRun(workflow, rows),
      failures: failures.get(workflow.id) ?? 0,
      live: liveRun(input.runs, workflow.id) !== undefined,
      createdAt: workflow.created_at,
      updatedAt: workflow.updated_at,
    };
  });
}

/**
 * The rows the list shows: every workflow that is not archived. Archived ones leave the list; a
 * link to one (a record's runs) still opens it.
 */
export function listedRows(rows: readonly WorkflowListRow[]) {
  return rows.filter((row) => !row.archived);
}

/** Whether a member's role changes system workflows: owners and admins (spec 10.5). */
export function managesSystemWorkflows(role: string | null | undefined): boolean {
  return (role ?? "").split(",").some((part) => {
    const name = part.trim();

    return name === "owner" || name === "admin";
  });
}

/** Whether the viewer may change this row: anyone a workspace workflow, managers a system one. */
const changeable = (row: Pick<WorkflowListRow, "system">, manager: boolean) =>
  !row.system || manager;

/** The order of the Status column: what needs attention first. */
const STATUS_ORDER = { suspended: 0, active: 1, paused: 2, draft: 3, archived: 4 } as const;

export const statusRank = (row: WorkflowListRow) => STATUS_ORDER[row.status.key];

/**
 * What the bulk menu offers for the selected rows: each action that would change one of them that
 * the viewer may change. A check is never archived.
 */
export function bulkActions(rows: readonly WorkflowListRow[], manager: boolean) {
  const actions = rows.map(rowAction(manager));

  return {
    pause: actions.some((can) => can.pause),
    resume: actions.some((can) => can.resume),
    archive: actions.some((can) => can.archive),
  };
}

/** What one row's `…` menu offers, by its status, whether it is a check, and the viewer's role. */
export function rowActions(
  row: Pick<WorkflowListRow, "status" | "archived" | "system" | "check">,
  manager: boolean,
) {
  if (!changeable(row, manager)) return { pause: false, resume: false, archive: false };

  return {
    pause: row.status.key === "active",
    resume: row.status.key === "paused" || row.status.key === "suspended",
    archive: !row.archived && !row.check,
  };
}

const rowAction =
  (manager: boolean) => (row: Pick<WorkflowListRow, "status" | "archived" | "system" | "check">) =>
    rowActions(row, manager);

/** The ids of the selected rows an action applies to: never a check to archive. */
export function actionIds(
  rows: readonly WorkflowListRow[],
  action: "pause" | "resume" | "archive",
  manager: boolean,
): string[] {
  return rows.flatMap((row) => (rowActions(row, manager)[action] ? [row.id] : []));
}

/**
 * The warning before pausing (spec 10.3), when a check is among the rows: its evidence, tasks or
 * claims stop until resume. `warningOf` gives a check's `pauseWarning` by its preset key. Null
 * when no check would pause, so the pause runs at once.
 */
export function pauseConfirm(
  rows: readonly Pick<WorkflowListRow, "name" | "check" | "presetKey" | "status">[],
  warningOf: (presetKey: string | null) => string | null,
): { readonly title: string; readonly warnings: readonly string[] } | null {
  const checks = rows.filter((row) => row.check && row.status.key === "active");

  if (checks.length === 0) return null;

  const only = checks.length === 1 ? checks[0] : undefined;

  const warnings = checks.map((row) => {
    const warning = warningOf(row.presetKey) ?? "It stops for this workspace until you resume it.";

    return only ? warning : `${row.name}: ${warning}`;
  });

  return {
    title: only ? `Pause ${only.name}?` : `Pause ${checks.length} system checks?`,
    warnings,
  };
}

/** The archive dialog's title when it has no single name to show. */
export function archiveTitle(count: number) {
  return `Archive ${count} ${count === 1 ? "workflow" : "workflows"}?`;
}

/** The bulk result as a toast line: "2 workflows paused. 1 left as it was: Already paused." */
export function bulkMessage(
  action: "pause" | "resume" | "archive",
  result: {
    readonly done: readonly string[];
    readonly skipped: readonly { readonly message: string }[];
  },
) {
  const verb = { pause: "paused", resume: "resumed", archive: "archived" }[action];
  const count = result.done.length;
  const done = `${count} ${count === 1 ? "workflow" : "workflows"} ${verb}.`;

  if (result.skipped.length === 0) return { ok: true, text: done };

  const reasons = [...new Set(result.skipped.map((skip) => skip.message))].join(" ");
  const left = `${result.skipped.length} left as ${result.skipped.length === 1 ? "it was" : "they were"}: ${reasons}`;

  return { ok: count > 0, text: count > 0 ? `${done} ${left}` : left };
}

/**
 * A link into the editor (`/workflows/<id>`), with the run and the step picked when given. The
 * editor reads `?run=` and `?step=` (spec 8.3, 8.6).
 */
export function workflowHref(
  id: string,
  pick: { readonly run?: string; readonly step?: string } = {},
) {
  const search = new URLSearchParams();

  if (pick.run) search.set("run", pick.run);

  if (pick.step) search.set("step", pick.step);

  const query = search.toString();

  return `/workflows/${encodeURIComponent(id)}${query ? `?${query}` : ""}`;
}

/** Suggestions under the New workflow composer: one event, one schedule, one sweep. */
export const NEW_WORKFLOW_SUGGESTIONS = [
  "When a deal moves to Won, post it in our #wins Slack channel",
  "Every Monday at 9:00, list the deals with no activity in two weeks",
  "When a contact is created without an email, find their email",
] as const;
