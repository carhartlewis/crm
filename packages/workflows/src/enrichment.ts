/**
 * The research status mirror (spec 5.4). The engine, not step code, copies the run status of a
 * `research-*` system workflow into the subject record's `enrichment_status`, so editing the
 * workflow can never leave a record at `pending`. The record UI reads only `enrichment_status`
 * (ADR 0030).
 */

/** The same IDs as `ENRICHMENT_STATUSES` in `@comp/core/records`. */
export type EnrichmentStatus = "pending" | "running" | "complete" | "failed" | "skipped";

export type RunStatus = "queued" | "running" | "waiting" | "succeeded" | "failed" | "canceled";

export const RESEARCH_PRESET_PREFIX = "research-";

/** True for a workflow whose runs the engine mirrors into `enrichment_status`. */
export function mirrorsEnrichment(workflow: { readonly presetKey: string | null }): boolean {
  return workflow.presetKey?.startsWith(RESEARCH_PRESET_PREFIX) ?? false;
}

export interface EnrichmentMirror {
  readonly status: EnrichmentStatus;
  /** Set only with `failed`: the run's error. */
  readonly error: string | null;
}

/**
 * The record's research status for a run's status. A succeeded run that ended with `comp.skip`
 * gives `skipped`. A canceled run gives `skipped` too, so the record never stays `running`.
 */
export function enrichmentStatusOf(run: {
  readonly status: RunStatus;
  readonly skippedReason: string | null;
  readonly error: string | null;
}): EnrichmentMirror {
  switch (run.status) {
    case "queued":
      return { status: "pending", error: null };
    case "running":
    case "waiting":
      return { status: "running", error: null };
    case "succeeded":
      return { status: run.skippedReason === null ? "complete" : "skipped", error: null };
    case "failed":
      return { status: "failed", error: run.error ?? "The research workflow failed." };
    case "canceled":
      return { status: "skipped", error: null };
  }
}

export type WorkflowStatus = "draft" | "active" | "paused" | "archived";

/**
 * The status a new record gets when its research workflow will not run: a paused, archived,
 * suspended or missing workflow (or one with no active version) means `skipped`. Null means a run
 * starts, and the run's own status takes over.
 */
export function enrichmentStatusWithoutRun(
  workflow: {
    readonly status: WorkflowStatus;
    readonly suspendedReason: string | null;
    readonly activeVersionId: string | null;
  } | null,
): EnrichmentStatus | null {
  if (!workflow) return "skipped";

  if (
    workflow.status !== "active" ||
    workflow.suspendedReason !== null ||
    workflow.activeVersionId === null
  )
    return "skipped";

  return null;
}
