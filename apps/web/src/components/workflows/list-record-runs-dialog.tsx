import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@crm/ui/components/dialog";
import { SkeletonLine } from "@crm/ui/patterns/skeleton-lines";
import { RunIcon } from "@crm/ui/patterns/workflow/run-mark";
import { RUN_STATE } from "@crm/ui/patterns/workflow/run-state";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { Suspense } from "react";
import { useMinuteClock } from "../../lib/minute-clock.ts";
import { relativeTime } from "../../lib/record-format.ts";
import type { RunSubjectKind } from "../../lib/record-runs.ts";
import { workflowHref } from "../../lib/workflow-list.ts";
import { runState } from "../../lib/workflow-runs.ts";
import { subjectRunsQuery } from "../../lib/workflows.ts";

const KIND_WORDS: Readonly<Record<RunSubjectKind, string>> = {
  company: "company",
  contact: "contact",
  deal: "deal",
};

interface RecordRunsProps {
  readonly userId: string;
  readonly workspaceId: string;
  readonly kind: RunSubjectKind;
  readonly subjectId: string;
  readonly onClose: () => void;
}

/**
 * One record's workflow runs, newest first: each run's workflow, its 8.1 mark and word, and when
 * it started. A run opens in its workflow's editor, picked in the logs. The runs are read when
 * the list opens; they do not sync.
 */
export default function RecordRunsDialog(props: RecordRunsProps) {
  return (
    <Dialog onOpenChange={(open) => !open && props.onClose()} open>
      <DialogContent className="select-none">
        <DialogHeader>
          <DialogTitle>Workflow runs</DialogTitle>
          <DialogDescription>
            {`Every workflow that ran on this ${KIND_WORDS[props.kind]}, newest first.`}
          </DialogDescription>
        </DialogHeader>
        <Suspense fallback={<RunsSkeleton />}>
          <RunList {...props} />
        </Suspense>
      </DialogContent>
    </Dialog>
  );
}

function RunsSkeleton() {
  return (
    <div aria-busy className="flex flex-col gap-3 py-1">
      <SkeletonLine size="base" />
      <SkeletonLine size="base" />
      <SkeletonLine size="base" />
    </div>
  );
}

function RunList({ userId, workspaceId, kind, subjectId }: RecordRunsProps) {
  const router = useRouter();
  const now = useMinuteClock();

  // The menu prefetched the runs as it opened the list; do not read them again on mount.
  const { data: runs } = useSuspenseQuery({
    ...subjectRunsQuery(userId, workspaceId, kind, subjectId),
    staleTime: 10_000,
  });

  if (runs.length === 0)
    return (
      <p className="text-sm text-pretty text-muted-foreground">No workflow has run on it yet.</p>
    );

  return (
    <ul className="-mx-2 flex max-h-96 flex-col overflow-y-auto overscroll-contain">
      {runs.map((run) => {
        const state = runState({
          status: run.status,
          error: run.error,
          skipped_reason: run.skippedReason,
        });

        const href = workflowHref(run.workflowId, { run: run.id });

        return (
          <li key={run.id}>
            <button
              className="flex w-full min-w-0 items-center gap-3 rounded-md px-2 py-2 text-left text-sm outline-none select-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
              // The editor's URL has no `?runs=`, so the list closes as it leaves.
              onClick={() => void router.navigate({ href })}
              type="button"
            >
              <span className="min-w-0 flex-1 truncate select-text">{run.workflowName}</span>
              <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums">
                <RunIcon state={state} />
                {`${RUN_STATE[state].word} · ${relativeTime(run.createdAt, now) ?? ""}`}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
