import { Skeleton } from "@crm/ui/components/skeleton";
import { StepDetail, type StepDetailTab } from "@crm/ui/patterns/workflow/step-detail";
import type { StepRunView, WorkflowStepView } from "@crm/ui/patterns/workflow/types";
import { Suspense } from "react";
import type { WorkflowRunDetail } from "../../lib/workflows.ts";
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
  /** The step in the opened run: its batches, for an `each` step. */
  readonly opened: WorkflowRunDetail["steps"][number] | undefined;
  readonly tab: StepDetailTab;
  readonly onTabChange: (tab: StepDetailTab) => void;
  readonly onClose: () => void;
}

/**
 * The step detail panel (spec 8.5): the `@crm/ui` pattern with this workflow's data. It loads in
 * its own chunk, warmed when a pointer enters a step; the Code tab's block loads on the tab's
 * hover or focus.
 */
export default function EditorDetail({
  userId,
  workspaceId,
  workflowId,
  step,
  run,
  opened,
  tab,
  onTabChange,
  onClose,
}: EditorDetailProps) {
  const { items, notFound } = stepItems(opened);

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
            />
          </Suspense>
        </PanelBoundary>
      )}
    />
  );
}
