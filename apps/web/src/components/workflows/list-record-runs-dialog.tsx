import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@comp/ui/components/dialog";
import { SkeletonLine } from "@comp/ui/patterns/skeleton-lines";
import { RunIcon } from "@comp/ui/patterns/workflow/run-mark";
import { RUN_STATE } from "@comp/ui/patterns/workflow/run-state";
import { and, eq, useLiveQuery } from "@tanstack/react-db";
import { useRouter } from "@tanstack/react-router";
import { useMinuteClock } from "../../lib/minute-clock.ts";
import { relativeTime } from "../../lib/record-format.ts";
import type { RunSubjectKind } from "../../lib/record-runs.ts";
import { workflowRunsCollection, workflowsCollection } from "../../lib/synced-workflows.ts";
import { workflowHref } from "../../lib/workflow-list.ts";
import { runState, subjectRuns } from "../../lib/workflow-runs.ts";

const KIND_WORDS: Readonly<Record<RunSubjectKind, string>> = {
  company: "company",
  contact: "contact",
  deal: "deal",
};

interface RecordRunsProps {
  readonly workspaceId: string;
  readonly kind: RunSubjectKind;
  readonly subjectId: string;
  readonly onClose: () => void;
}

/**
 * One record's workflow runs, newest first: each run's workflow, its 8.1 mark and word, and when
 * it started. A run opens in its workflow's editor, picked in the logs. The runs are synced, so a
 * run that starts or ends while the list is open shows at once.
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
        <RunList {...props} />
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

export function RunList({
  workspaceId,
  kind,
  subjectId,
}: Omit<RecordRunsProps, "kind" | "onClose"> & { kind: RunSubjectKind | "policy" }) {
  const router = useRouter();
  const now = useMinuteClock();

  // The menu started the syncs as it opened the list.
  const runRows = useLiveQuery({
    query: (q) =>
      q
        .from({ run: workflowRunsCollection(workspaceId) })
        .where(({ run }) => and(eq(run.subject_kind, kind), eq(run.subject_id, subjectId))),
  });

  const workflowRows = useLiveQuery({
    query: (q) => q.from({ workflow: workflowsCollection(workspaceId) }),
  });

  if (!runRows.isReady || !workflowRows.isReady) return <RunsSkeleton />;

  const runs = subjectRuns(runRows.data, workflowRows.data, kind, subjectId);

  if (runs.length === 0)
    return (
      <p className="text-sm text-pretty text-muted-foreground">No workflow has run on it yet.</p>
    );

  return (
    <ul className="-mx-2 flex max-h-96 flex-col overflow-y-auto overscroll-contain">
      {runs.map(({ run, workflowName }) => {
        const state = runState(run);
        const href = workflowHref(run.workflow_id, { run: run.id });

        return (
          <li key={run.id}>
            <button
              className="flex w-full min-w-0 items-center gap-3 rounded-md px-2 py-2 text-left text-sm outline-none select-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
              // The editor's URL has no `?runs=`, so the list closes as it leaves.
              onClick={() => void router.navigate({ href })}
              type="button"
            >
              <span className="min-w-0 flex-1 truncate select-text">{workflowName}</span>
              <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums">
                <RunIcon state={state} />
                {`${RUN_STATE[state].word} · ${relativeTime(run.created_at, now) ?? ""}`}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
