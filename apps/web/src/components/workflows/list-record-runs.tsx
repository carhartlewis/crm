import { preloadable } from "@crm/ui/lib/preloadable";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Suspense } from "react";
import { type RunSubjectKind, useRecordRuns } from "../../lib/record-runs.ts";
import { sessionQuery } from "../../lib/session.ts";
import { subjectRunsQuery } from "../../lib/workflows.ts";

/** The runs list itself loads on demand: most visits never open it. */
const RecordRunsDialog = preloadable(() => import("./list-record-runs-dialog.tsx"));

/**
 * Opens a record's Workflow runs (spec 8.9) from its `…` menu: warms the list's chunk and its
 * runs, then sets `?runs=<kind>:<id>`, so the list opens with data.
 */
export function useOpenRecordRuns() {
  const queryClient = useQueryClient();
  const { data: current } = useSuspenseQuery(sessionQuery);
  const runs = useRecordRuns();

  return (kind: RunSubjectKind, id: string) => {
    const userId = current?.user.id;
    const workspaceId = current?.session.activeOrganizationId;

    void RecordRunsDialog.preload();

    if (userId && workspaceId)
      void queryClient.prefetchQuery(subjectRunsQuery(userId, workspaceId, kind, id));

    runs.open(kind, id);
  };
}

/** The record `…` menu's item that opens the list. */
export const RECORD_RUNS_LABEL = "Workflow runs";

/**
 * The Workflow runs list, mounted once in the shell so `?runs=` opens it over any page, a record
 * sheet included.
 */
export function RecordRuns({ userId, workspaceId }: { userId: string; workspaceId: string }) {
  const { target, close } = useRecordRuns();

  if (!target) return null;

  return (
    <Suspense fallback={null}>
      <RecordRunsDialog
        key={`${target.kind}:${target.id}`}
        kind={target.kind}
        onClose={close}
        subjectId={target.id}
        userId={userId}
        workspaceId={workspaceId}
      />
    </Suspense>
  );
}
