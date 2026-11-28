import { Option, Schema } from "effect";
import { queryOptions } from "@tanstack/react-query";
import { request } from "./api-fetch.ts";
import type { WorkflowRunRow, WorkflowStepItemRow } from "./synced-workflows.ts";
import { type WorkflowRunDetail, workflowKeys } from "./workflows.ts";

/**
 * "Fill the rest" in the field menu and the column header (spec 9.1): the words for a fill's
 * progress and result, and when to offer "Fill again with the new brief". Pure, apart from the
 * run read; the run and its batches arrive through Electric, the record counts through the run.
 */

/** The `fill-field` workflow's `each` step: one batch of records per agent session. */
export const FILL_STEP = "fill";

const ENDED = new Set(["succeeded", "failed", "canceled"]);

/** How many batches of a run have ended: the key that makes the run read fetch again. */
export function endedBatches(
  items: readonly Pick<WorkflowStepItemRow, "run_id" | "status">[],
  runId: string,
) {
  return items.filter((item) => item.run_id === runId && ENDED.has(item.status)).length;
}

/**
 * The version of a fill's batches: how many the plan has listed, and how many have ended. The run
 * read fetches again when it changes, so the total shows as soon as the plan lists the batches,
 * not only after the first batch ends.
 */
export function fillReadVersion(
  items: readonly Pick<WorkflowStepItemRow, "run_id" | "status">[],
  runId: string,
) {
  const listed = items.filter((item) => item.run_id === runId).length;

  return `${listed}:${endedBatches(items, runId)}`;
}

/**
 * The fill run with its batches' records and answers. Its key holds the batches' version
 * (`fillReadVersion`), so it fetches again when the plan lists batches and each time one ends
 * (the batches sync; the records and answers do not).
 */
export const fillRunQuery = (
  userId: string,
  workspaceId: string,
  run: Pick<WorkflowRunRow, "id" | "workflow_id">,
  version: string | number,
) =>
  queryOptions({
    queryKey: [
      ...workflowKeys.run(userId, workspaceId, run.workflow_id, run.id),
      "fill",
      version,
    ] as const,
    queryFn: () =>
      request<WorkflowRunDetail>(
        `/api/workflows/${encodeURIComponent(run.workflow_id)}/runs/${encodeURIComponent(run.id)}`,
      ),
    staleTime: Number.POSITIVE_INFINITY,
  });

/** One batch of the run read: its record ids and the agent's answer. */
export type FillBatch = Pick<
  WorkflowRunDetail["steps"][number]["items"][number],
  "status" | "items" | "output"
>;

const BatchAnswer = Schema.Struct({
  filled: Schema.optional(Schema.Number),
  unanswered: Schema.optional(Schema.Number),
});

const decodeAnswer = Schema.decodeUnknownOption(BatchAnswer);
const decodeIds = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown));

/** Records, and what became of them, across a fill's batches. */
export interface FillCounts {
  /** Records the plan listed. */
  readonly total: number;
  /** Records in batches that ended. */
  readonly done: number;
  readonly filled: number;
  readonly notFound: number;
  /** Records in batches that failed. */
  readonly failed: number;
}

export function fillCounts(batches: readonly FillBatch[]): FillCounts {
  let total = 0;
  let done = 0;
  let filled = 0;
  let notFound = 0;
  let failed = 0;

  for (const batch of batches) {
    const size = Option.match(decodeIds(batch.items), {
      onNone: () => 0,
      onSome: (ids) => ids.length,
    });

    total += size;

    if (!ENDED.has(batch.status)) continue;

    done += size;

    if (batch.status === "failed") failed += size;

    if (batch.status !== "succeeded") continue;

    const answer = Option.getOrUndefined(decodeAnswer(batch.output));

    filled += answer?.filled ?? 0;
    notFound += answer?.unanswered ?? 0;
  }

  return { total, done, filled, notFound, failed };
}

/** The `fill` step's batches in a run read, or none before the plan has listed them. */
export function fillBatches(detail: Pick<WorkflowRunDetail, "steps"> | undefined) {
  return detail?.steps.find((step) => step.key === FILL_STEP)?.items ?? [];
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** A fill's status for the field menu and the column header. */
export interface FillWords {
  /** "Filling 120 of 480", "Filled 410 · 70 not found". */
  readonly text: string;
  readonly live: boolean;
  /** Some records had no answer: "Not found" opens the run. */
  readonly notFound: boolean;
}

/**
 * The words for one fill run: "Queued", "Filling 120 of 480" while it works, then "Filled 410 ·
 * 70 not found", "Nothing to fill", "Stopped · 120 filled" or "Fill failed".
 */
export function fillWords(
  run: Pick<WorkflowRunRow, "status" | "skipped_reason">,
  counts: FillCounts | null,
): FillWords {
  const notFound = (counts?.notFound ?? 0) > 0;

  switch (run.status) {
    case "queued":
      return { text: "Fill queued", live: true, notFound: false };
    case "running":
    case "waiting":
      return {
        text: counts && counts.total > 0 ? `Filling ${counts.done} of ${counts.total}` : "Filling",
        live: true,
        notFound,
      };
    case "succeeded": {
      if (run.skipped_reason !== null || counts?.total === 0)
        return { text: "Nothing to fill", live: false, notFound: false };

      if (!counts) return { text: "Filled", live: false, notFound: false };

      const parts = [
        `Filled ${counts.filled}`,
        notFound ? `${counts.notFound} not found` : null,
        counts.failed > 0 ? `${counts.failed} failed` : null,
      ];

      return { text: parts.filter(Boolean).join(" · "), live: false, notFound };
    }

    case "canceled":
      return {
        text: counts ? `Stopped · ${counts.filled} filled` : "Stopped",
        live: false,
        notFound,
      };
    default:
      return { text: "Fill failed", live: false, notFound };
  }
}

/**
 * Whether the field menu offers "Fill again with the new brief": the field is agent-filled with a
 * brief, has values, and changed after its newest fill (or after it was made). Fields have no
 * column for when the brief changed, so any edit of the field counts.
 */
export function offersRefill(
  field: {
    readonly agent_filled: boolean;
    readonly agent_brief: string | null;
    readonly created_at: string;
    readonly updated_at: string;
  },
  filled: number,
  lastFill: Pick<WorkflowRunRow, "created_at"> | null,
) {
  if (!field.agent_filled || !field.agent_brief || filled === 0) return false;

  const since = lastFill?.created_at ?? field.created_at;

  return Date.parse(field.updated_at) > Date.parse(since);
}

/** The empty field's note (spec 9.1): research fills new records; the rest wait for a fill. */
export function emptyFieldNote(entity: { readonly many: string }, empty: number) {
  return `New ${entity.many} get this filled by research. Fill the rest for the ${empty} that existed before.`;
}

/** The confirm dialog's question (spec 9.1). */
export function fillQuestion(
  estimate: { readonly count: number; readonly label: string },
  entity: { readonly one: string; readonly many: string },
) {
  return `Fill ${estimate.label} on ${plural(estimate.count, entity.one, entity.many)}?`;
}

/** What the dialog says when a field has more empty records than one fill takes. */
export function tooManyWords(
  estimate: { readonly count: number; readonly max: number; readonly label: string },
  entity: { readonly many: string },
) {
  return `${estimate.count} ${entity.many} have no ${estimate.label}, more than one fill takes (${estimate.max}). An owner or admin can raise the limit in the fill-field workflow.`;
}

const DAY_MS = 86_400_000;

/**
 * Whether the column header shows a fill: while it runs, and for a day after it ends, so the
 * header does not keep an old result.
 */
export function showsInHeader(
  run: Pick<WorkflowRunRow, "finished_at" | "created_at">,
  words: Pick<FillWords, "live">,
  now: number,
) {
  if (words.live) return true;

  return now - Date.parse(run.finished_at ?? run.created_at) < DAY_MS;
}
