import type { WorkflowDefinition } from "@comp/workflows/definition";
import type { RunStart } from "@comp/workflows/graph";
import type { JsonObject } from "@comp/workflows/json";
import type { RunRow, VersionRow, WorkflowRow } from "../workflow-store.ts";

/** The tables the engine makes ids for. */
export type EngineIdKind =
  | "workflow"
  | "workflow_version"
  | "workflow_trigger"
  | "workflow_run"
  | "workflow_step_run"
  | "workflow_step_item";

/** A manual run or a preview (spec 4.5, 6). */
export interface StartRunInput {
  readonly workspaceId: string;
  readonly workflowId: string;
  readonly kind: "manual" | "preview";
  /** What the manual run takes (`manual.input`); checked against the definition. */
  readonly input?: JsonObject | null;
  /** The record the run is about; by default from `manual.subject`. */
  readonly subject?: { readonly kind: string; readonly id: string } | null;
  /** A double press with the same key starts one run. */
  readonly requestKey?: string | null;
  /** One live run per key; by default `<subject kind>:<subject id>` when `manual.dedupe`. */
  readonly dedupeKey?: string | null;
  /** The member who pressed Run; null for the engine itself (the cut-over). */
  readonly startedBy: string | null;
  /** A preview runs this version; by default the engine saves the draft as a preview version. */
  readonly versionId?: string | null;
}

export type StartRunResult =
  | { readonly ok: true; readonly runId: string; readonly existing: boolean }
  | {
      readonly ok: false;
      readonly reason: "not_found" | "not_published" | "invalid" | "not_runnable";
      readonly message: string;
    };

export type RunRefusal = Extract<StartRunResult, { readonly ok: false }>;

/** What a run of a workflow runs: its version, decoded. */
export interface RunTarget {
  readonly ok: true;
  readonly workflow: WorkflowRow;
  readonly version: VersionRow;
  readonly definition: WorkflowDefinition;
}

/** What the agent's `workflow-settle` hook reports. */
export interface SettleInput {
  readonly runId: string;
  readonly nodeKey: string;
  readonly itemIndex: number | null;
  readonly sessionId: string;
  /** `completed`, `failed`, `cancelled`, or `paused` when the turn waits for a person. */
  readonly outcome: string;
}

export type SettleResult =
  | { readonly ok: true; readonly settled: boolean }
  | { readonly ok: false; readonly status: 404 | 502; readonly message: string };

/** One pass's view of a run: its rows and its definition. */
export interface PassContext {
  readonly run: RunRow;
  readonly workflow: WorkflowRow;
  readonly definition: WorkflowDefinition;
  readonly start: RunStart;
  readonly preview: boolean;
}

/** What one reaper tick did. */
export interface ReapSummary {
  leases: number;
  lost: number;
  stalled: number;
  waits: number;
  prunedRuns: number;
  prunedPreviews: number;
  reconciled: number;
}
