import { Skeleton } from "@comp/ui/components/skeleton";
import { StepDetail, type StepDetailTab } from "@comp/ui/patterns/workflow/step-detail";
import type { StepRunView, WorkflowStepView } from "@comp/ui/patterns/workflow/types";
import { Suspense } from "react";
import type { WorkflowRunItemRow } from "../../lib/synced-workflows.ts";
import { stepItems } from "./editor-model.ts";
import { EditorCodeLazy } from "./editor-preload.ts";
import { PanelBoundary } from "./panel-boundary.tsx";

export interface EditorDetailProps {
  readonly userId: string;
  readonly workspaceId: string;
  readonly workflowId: string;
  readonly step: WorkflowStepView;
  /** The step in the run the canvas shows. */
  readonly run: StepRunView | undefined;
  /** The synced batches of the run on screen, for an `each` step's list. */
  readonly batches: readonly WorkflowRunItemRow[];
  /** The synced draft revision, so the Code tab reads the code it is at. */
  readonly revision: number;
  readonly tab: StepDetailTab;
  readonly onTabChange: (tab: StepDetailTab) => void;
  readonly onClose: () => void;
}

/**
 * The step detail panel (spec 8.5): the `@comp/ui` pattern with this workflow's data. It loads in
 * its own chunk, warmed when a pointer enters a step; the Code tab's block loads on the tab's
 * hover or focus.
 */
export default function EditorDetail({
  userId,
  workspaceId,
  workflowId,
  step,
  run,
  batches,
  revision,
  tab,
  onTabChange,
  onClose,
}: EditorDetailProps) {
  const { items, notFound } = stepItems(batches, step.key);

  return (
    <StepDetail
      step={step}
      run={run}
      tab={tab}
      onTabChange={onTabChange}
      onClose={onClose}
      items={items}
      notFound={notFound}
      onCodeIntent={() => void EditorCodeLazy.preload()}
      renderCode={() => (
        <PanelBoundary what="the step's code" resetKey={step.key} className="p-0">
          <Suspense fallback={<Skeleton className="h-40 w-full" />}>
            <EditorCodeLazy
              userId={userId}
              workspaceId={workspaceId}
              workflowId={workflowId}
              stepKey={step.key}
              revision={revision}
            />
          </Suspense>
        </PanelBoundary>
      )}
    />
  );
}
