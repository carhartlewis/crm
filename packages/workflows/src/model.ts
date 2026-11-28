/**
 * The value sets of the workflow tables (spec 7), for the Prisma contract, the API and the UI.
 * The tables themselves live in `packages/core/src/prisma/contract.prisma`.
 */

export const WORKFLOW_OWNER_KINDS = ["workspace", "system"] as const;

export type WorkflowOwnerKind = (typeof WORKFLOW_OWNER_KINDS)[number];

export const WORKFLOW_STATUSES = ["draft", "active", "paused", "archived"] as const;

export type WorkflowStatusValue = (typeof WORKFLOW_STATUSES)[number];

export const SUSPENDED_REASONS = ["repeated_failures", "publisher_left"] as const;

export type SuspendedReason = (typeof SUSPENDED_REASONS)[number];

export const VERSION_SOURCES = ["member", "preset", "preset_reset"] as const;

export type VersionSource = (typeof VERSION_SOURCES)[number];

export const TRIGGER_TYPES = ["event", "schedule"] as const;

export type TriggerType = (typeof TRIGGER_TYPES)[number];

export const RUN_TRIGGER_TYPES = ["event", "schedule", "manual", "preview"] as const;

export type RunTriggerType = (typeof RUN_TRIGGER_TYPES)[number];

export const RUN_STATUSES = [
  "queued",
  "running",
  "waiting",
  "succeeded",
  "failed",
  "canceled",
] as const;

export type RunStatusValue = (typeof RUN_STATUSES)[number];

export const ITEM_STATUSES = [
  "pending",
  "running",
  "waiting",
  "succeeded",
  "failed",
  "canceled",
] as const;

export type ItemStatusValue = (typeof ITEM_STATUSES)[number];

/** A run is live (it holds the dedupe slot of its subject) until it ends. */
export function isLiveRun(status: RunStatusValue): boolean {
  return status === "queued" || status === "running" || status === "waiting";
}

/** After this many failed runs in a row, the reaper suspends the workflow. */
export const MAX_CONSECUTIVE_FAILURES = 10;

/** The default `workflow.concurrency`. */
export const DEFAULT_CONCURRENCY = 5;

/** Ready steps one pass starts at the same time (spec 5.1 step 4). */
export const MAX_PARALLEL_STEPS = 4;

/** Limits (spec 5.3), in milliseconds. */
export const LIMITS = {
  codeStepMs: 5 * 60_000,
  runComputeMs: 30 * 60_000,
  agentLeaseDefaultMs: 30 * 60_000,
  agentLeaseMaxMs: 2 * 3_600_000,
  waitMaxMs: 30 * 86_400_000,
  /** A step token lives for the step's limit plus one minute. */
  stepTokenMs: 6 * 60_000,
} as const;

/** The newest draft checkpoints kept (undo history for the agent's edits). */
export const MAX_DRAFT_CHECKPOINTS = 50;
