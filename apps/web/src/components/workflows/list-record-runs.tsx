import { preloadable } from "@comp/ui/lib/preloadable";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Suspense } from "react";
import { type RunSubjectKind, useRecordRuns } from "../../lib/record-runs.ts";
import { sessionQuery } from "../../lib/session.ts";

/** The runs list itself loads on demand: most visits never open it. */
const RecordRunsDialog = preloadable(() => import("./list-record-runs-dialog.tsx"));

/**
 * Opens a record's Workflow runs (spec 8.9) from its `…` menu: warms the list's chunk and starts
 * the workflow and run syncs (a dynamic import keeps TanStack DB out of cold entry), then sets
 * `?runs=<kind>:<id>`, so the list opens with data.
 */
export function useOpenRecordRuns() {
  const { data: current } = useSuspenseQuery(sessionQuery);
  const runs = useRecordRuns();

  return (kind: RunSubjectKind, id: string) => {
    const workspaceId = current?.session.activeOrganizationId;

    void RecordRunsDialog.preload();

    if (workspaceId)
      void import("../../lib/synced-workflows.ts")
        .then(({ preloadWorkflows }) => preloadWorkflows(workspaceId, "list"))
        .catch(() => undefined);

    runs.open(kind, id);
  };
}

/** The record `…` menu's item that opens the list. */
export const RECORD_RUNS_LABEL = "Workflow runs";

/**
 * The Workflow runs list, mounted once in the shell so `?runs=` opens it over any page, a record
 * sheet included.
 */
export function RecordRuns({ workspaceId }: { workspaceId: string }) {
  const { target, close } = useRecordRuns();

  if (!target) return null;

  return (
    <Suspense fallback={null}>
      <RecordRunsDialog
        key={`${target.kind}:${target.id}`}
        kind={target.kind}
        onClose={close}
        subjectId={target.id}
        workspaceId={workspaceId}
      />
    </Suspense>
  );
}
