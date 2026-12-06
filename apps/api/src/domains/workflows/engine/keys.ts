import { LIMITS, type RunStatusValue } from "@comp/workflows/model";

/** The engine's limits, marks and messages (spec 5). */

/** Finished runs are deleted this long after they finished, except a record's latest run. */
export const RUN_RETENTION_MS = 30 * 86_400_000;

/** Preview versions, and the preview runs on them, are deleted after this long. */
export const PREVIEW_RETENTION_MS = 7 * 86_400_000;

/** Rows one pruning statement deletes, so its locks stay short. */
export const PRUNE_BATCH = 250;

/** Runs, and preview versions, one reaper tick deletes at most. */
export const PRUNE_PER_TICK = 1000;

/**
 * Retention batches per tick: a tick reads at most `pruneWindow * PRUNE_WINDOWS` runs (see
 * `EngineSettings`) however many each record keeps.
 */
export const PRUNE_WINDOWS = 4;

/** Where run retention goes on next tick: a finish time, or none to start from the oldest. */
export const PRUNE_CURSOR = "workflow:prune:runs:cursor";

export const PRUNE_CURSOR_SECONDS = 86_400;

/** A pass holds its run's slot this long; it is renewed before each batch of steps. */
export const PASS_LEASE_MS = LIMITS.codeStepMs + 2 * 60_000;

/** A run's pass mark lives this long; the reaper treats a `running` run without one as lost. */
export const PASS_MARK_SECONDS = Math.ceil(PASS_LEASE_MS / 1000);

/** A run with no free slot, or items with no free slot, try again this much later. */
export const BUSY_DELAY_MS = 5000;

/** A queued run with no job is picked up after this long. */
export const LOST_RUN_MS = 60_000;

export const PROVISION_MARK_SECONDS = 30 * 86_400;

/** Run again for records still waiting when research became system workflows (spec 10). */
export const CUTOVER_MARK = "workflow:cutover:research:v1";

/** Records the cut-over reads per page; it reads pages until one comes back short. */
export const CUTOVER_PAGE = 500;

/** Open records older than this with no live research run are reconciled by the reaper. */
export const STALE_RECORD_MS = 15 * 60_000;

/** The reaper reconciles open records at most this often, and this many at a time. */
export const RECONCILE_EVERY_SECONDS = 10 * 60;
export const RECONCILE_LIMIT = 200;

export const RECONCILE_MARK = "workflow:reconcile:records";

/** A `comp.wait` resumes at least this much later, so a zero wait cannot spin. */
export const MIN_WAIT_MS = 5000;

/** Compute a code step has used across its executions (a `comp.wait` resumes it). */
export const computeKey = (runId: string, nodeKey: string) =>
  `workflow:compute:${runId}:${nodeKey}`;

/** Long enough for the longest run: a wait lasts at most 30 days. */
export const COMPUTE_MARK_SECONDS = 31 * 86_400;

/** A settle that came before its step stored the session; the step reads it once it does. */
export const earlyKey = (runId: string, nodeKey: string, itemIndex: number | null) =>
  `workflow:early-settle:${runId}:${nodeKey}:${itemIndex ?? "-"}`;

export const EARLY_SETTLE_SECONDS = 15 * 60;

/** Dispatch asks for a workspace's provision job at most this often. */
export const provisionKey = (workspaceId: string) => `workflow:provision-request:${workspaceId}`;

export const PROVISION_REQUEST_SECONDS = 60;

/** A run with no free slot keeps one retry job; the mark ends before that job runs. */
export const busyKey = (runId: string) => `workflow:busy:${runId}`;

export const passKey = (runId: string) => `workflow:pass:${runId}`;

/** Items that wait for a slot keep one retry job; the mark ends before that job runs. */
export const blockedKey = (runId: string) => `workflow:blocked:${runId}`;

export const BLOCKED_MARK_SECONDS = 4;

/** At most one follow-up job per run in 5 seconds for jobs that found the run in a pass. */
export const rewakeKey = (runId: string) => `workflow:rewake:${runId}`;

/** A manual run of a check (ADR 0057). */
export const NOT_RUNNABLE_MESSAGE =
  "A system check runs on its own events. It cannot be started by hand.";

/** What a preview records for a check's built-in step. */
export const BUILTIN_PREVIEW_SUMMARY = "Would run the built-in check in Comp AI.";

export const AGENT_QUESTION_ERROR =
  "The agent asked a question, and nobody can answer it in a workflow.";

export const AGENT_UNFINISHED_ERROR = "The agent did not finish.";

/** Run statuses that still hold work. */
export const LIVE_STATUSES: readonly RunStatusValue[] = ["queued", "running", "waiting"];
