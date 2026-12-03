import { preloadable } from "@comp/ui/lib/preloadable";
import type { WorkflowCanvasProps } from "@comp/ui/patterns/workflow/workflow-canvas";

/**
 * The editor's heavy parts, each its own chunk (spec 8.3, 8.5, 8.10): the canvas (with
 * `@xyflow/react`), the step detail panel and the read-only code block. None of them is in cold
 * entry. This module is light, so the list can import it statically and warm the canvas when a
 * pointer enters or focus reaches a workflow row.
 */

export const WorkflowCanvasLazy = preloadable<WorkflowCanvasProps>(() =>
  import("@comp/ui/patterns/workflow/workflow-canvas").then((module) => ({
    default: module.WorkflowCanvas,
  })),
);

export const EditorDetailLazy = preloadable(() => import("./editor-detail.tsx"));

export const EditorCodeLazy = preloadable(() => import("./editor-code.tsx"));

/** Warms the canvas chunk, as on a workflow row's hover or focus. Safe to call often. */
export function preloadWorkflowCanvas() {
  void WorkflowCanvasLazy.preload();
}

/** Warms the detail panel, as when a pointer enters a step on the canvas. */
export function preloadStepDetail() {
  void EditorDetailLazy.preload();
}
