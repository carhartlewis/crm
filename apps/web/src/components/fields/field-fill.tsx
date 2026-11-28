import { ENTITY_NAMES } from "@crm/core/fields";
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@crm/ui/components/dropdown-menu";
import { ConfirmDialog } from "@crm/ui/patterns/confirm-dialog";
import { useLiveQuery } from "@tanstack/react-db";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import {
  fillBatches,
  fillCounts,
  fillQuestion,
  fillReadVersion,
  fillRunQuery,
  fillWords,
  offersRefill,
  showsInHeader,
  tooManyWords,
} from "../../lib/field-fill.ts";
import type { FieldDefinition } from "../../lib/fields.ts";
import {
  cancelRunMutation,
  startFillMutation,
  workflowRunsCollection,
  workflowStepItemsCollection,
  workflowsCollection,
} from "../../lib/synced-workflows.ts";
import { useMinuteClock } from "../../lib/minute-clock.ts";
import { workflowHref } from "../../lib/workflow-list.ts";
import { fieldFill } from "../../lib/workflow-runs.ts";
import { type FillEstimate, fillDecision, fillEstimateQuery } from "../../lib/workflows.ts";

/**
 * "Fill the rest" (spec 9.1): the cost check before a fill starts, the confirm above 50 records,
 * the live status in the field menu and the column header, Stop, "Not found" and "Fill again
 * with the new brief". The fill is a run of the `fill-field` system workflow; its run and batches
 * arrive through Electric, and the record counts through the run read.
 */

interface FillScope {
  readonly userId: string;
  readonly workspaceId: string;
}

/** A field's newest fill and its words, live. Null when the field was never filled. */
export function useFieldFillStatus({ userId, workspaceId }: FillScope, fieldId: string) {
  const runs = useLiveQuery({
    query: (q) => q.from({ run: workflowRunsCollection(workspaceId) }),
  });

  const items = useLiveQuery({
    query: (q) => q.from({ item: workflowStepItemsCollection(workspaceId) }),
  });

  const fill = fieldFill(runs.data ?? [], items.data ?? [], fieldId);
  const version = fill ? fillReadVersion(items.data ?? [], fill.run.id) : "";

  const detail = useQuery({
    ...fillRunQuery(userId, workspaceId, fill?.run ?? { id: "", workflow_id: "" }, version),
    enabled: fill !== null,
    placeholderData: keepPreviousData,
  });

  if (!fill) return null;

  const counts = detail.data?.id === fill.run.id ? fillCounts(fillBatches(detail.data)) : null;

  return { run: fill.run, words: fillWords(fill.run, counts) };
}

/**
 * The column header of an agent-filled field: its label, and while a fill runs (or for a day
 * after) its status, muted: "Filling 120 of 480", then "Filled 410 · 70 not found".
 */
export function FieldFillHeader({
  label,
  fieldId,
  ...scope
}: FillScope & { readonly label: string; readonly fieldId: string }) {
  const status = useFieldFillStatus(scope, fieldId);
  const now = useMinuteClock();
  const shown = status && showsInHeader(status.run, status.words, now);

  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="truncate">{label}</span>
      {shown ? (
        <span className="shrink-0 font-normal text-muted-foreground tabular-nums">
          {status.words.text}
        </span>
      ) : null}
    </span>
  );
}

/**
 * The fill part of a field's `…` menu: the status of its newest fill, then Stop while one runs,
 * or Fill the rest, Fill again with the new brief, and Not found. `onFill` starts the cost check.
 */
export function FieldFillMenuItems({
  field,
  filled,
  empty,
  onFill,
  pending = false,
  ...scope
}: FillScope & {
  readonly field: FieldDefinition;
  /** Records with a value for the field. */
  readonly filled: number;
  /** Live records without one. */
  readonly empty: number;
  readonly onFill: (field: FieldDefinition, refill: boolean) => void;
  /** A press of Fill for this field is still checking or starting: the fill items wait. */
  readonly pending?: boolean;
}) {
  const router = useRouter();
  const status = useFieldFillStatus(scope, field.id);

  const stop = useMutation({
    ...cancelRunMutation,
    onSuccess: (canceled) =>
      toast.success(
        canceled ? "Fill stopped. Values already found are kept." : "That fill had already ended.",
      ),
    onError: (error) => toast.error(error.message),
  });

  if (!field.agent_filled) return null;

  const live = status?.words.live ?? false;
  const refill = !live && offersRefill(field, filled, status?.run ?? null);

  const items = [
    live && status ? (
      <DropdownMenuItem
        disabled={stop.isPending}
        key="stop"
        onClick={() =>
          stop.mutate({
            workspaceId: scope.workspaceId,
            id: status.run.workflow_id,
            runId: status.run.id,
          })
        }
      >
        Stop filling
      </DropdownMenuItem>
    ) : null,
    !live && empty > 0 ? (
      <DropdownMenuItem disabled={pending} key="fill" onClick={() => onFill(field, false)}>
        Fill the rest
      </DropdownMenuItem>
    ) : null,
    refill ? (
      <DropdownMenuItem disabled={pending} key="refill" onClick={() => onFill(field, true)}>
        Fill again with the new brief
      </DropdownMenuItem>
    ) : null,
    status?.words.notFound ? (
      <DropdownMenuItem
        key="not-found"
        onClick={() =>
          void router.navigate({
            href: workflowHref(status.run.workflow_id, { run: status.run.id, step: "fill" }),
          })
        }
      >
        Not found
      </DropdownMenuItem>
    ) : null,
  ].filter(Boolean);

  if (!status && items.length === 0) return null;

  return (
    <>
      <DropdownMenuGroup>
        {status ? <DropdownMenuLabel>{status.words.text}</DropdownMenuLabel> : null}
        {items}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
    </>
  );
}

/** The system workflow that runs every fill (spec 9.1). */
const FILL_PRESET = "fill-field";

/** A press that needs a yes, or that cannot start, after the cost check. */
interface Asking {
  readonly field: FieldDefinition;
  readonly refill: boolean;
  readonly estimate: FillEstimate;
  readonly decision: "confirm" | "too_many";
}

/**
 * The press of Fill the rest (or Fill again): reads the estimate, then starts at once at 50
 * records or fewer, asks above that, and explains when the field has more empty records than
 * one fill takes. Render `dialog` once on the page.
 */
export function useFillPress({ userId, workspaceId }: FillScope) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const [asking, setAsking] = useState<Asking | null>(null);

  const start = useMutation({
    ...startFillMutation,
    onSuccess: ({ existing }) => {
      setAsking(null);
      toast.success(
        existing
          ? "Your agents are already filling this field."
          : "Your agents are filling the rest. The field's menu shows how far they got.",
      );
    },
  });

  const press = useMutation({
    mutationFn: async ({ field, refill }: { field: FieldDefinition; refill: boolean }) => {
      const estimate = await queryClient.fetchQuery(
        fillEstimateQuery(userId, workspaceId, field.id, refill),
      );

      const decision = fillDecision(estimate);

      if (decision === "start") await start.mutateAsync({ workspaceId, fieldId: field.id, refill });

      return { field, refill, estimate, decision };
    },
    onSuccess: ({ field, refill, estimate, decision }) => {
      if (decision === "nothing")
        toast.success(
          refill
            ? `Your agents set no ${field.label} values to fill again.`
            : `Every ${ENTITY_NAMES[field.entity].one} already has ${field.label}.`,
        );
      else if (decision !== "start") setAsking({ field, refill, estimate, decision });
    },
    onError: (error) => toast.error(error.message),
  });

  const names = asking ? ENTITY_NAMES[asking.field.entity] : null;

  const close = () => {
    setAsking(null);
    start.reset();
  };

  const dialog =
    asking && names ? (
      asking.decision === "confirm" ? (
        <ConfirmDialog
          confirmLabel={`Fill ${asking.estimate.count} ${names.many}`}
          description="Your agents research each one."
          error={start.error?.message}
          onConfirm={() =>
            start.mutate({ workspaceId, fieldId: asking.field.id, refill: asking.refill })
          }
          onOpenChange={(open) => !open && close()}
          open
          pending={start.isPending}
          title={fillQuestion(asking.estimate, names)}
        />
      ) : (
        <ConfirmDialog
          confirmLabel="Open the fill workflow"
          description={tooManyWords(asking.estimate, names)}
          keepLabel="Close"
          onConfirm={() => {
            close();

            // The `fill-field` system workflow holds the limit. Before the workflows sync has
            // its row, go to the list instead.
            const preset = workflowsCollection(workspaceId).toArray.find(
              (workflow) => workflow.preset_key === FILL_PRESET,
            );

            if (preset) void router.navigate({ href: workflowHref(preset.id) });
            else void router.navigate({ to: "/workflows" });
          }}
          onOpenChange={(open) => !open && close()}
          open
          title={`Too many ${names.many} to fill at once`}
        />
      )
    ) : null;

  return {
    // One press at a time: a second press while the first checks would start a second check.
    press: (field: FieldDefinition, refill: boolean) => {
      if (!press.isPending) press.mutate({ field, refill });
    },
    pending: press.isPending,
    /** The field whose press is checking the estimate or starting, for its row's note. */
    pendingFieldId: press.isPending ? (press.variables?.field.id ?? null) : null,
    dialog,
  };
}
