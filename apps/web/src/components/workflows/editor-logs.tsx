import { useSecondClock } from "@comp/ui/patterns/workflow/clock";
import { isLive, runDetail as runWordDetail } from "@comp/ui/patterns/workflow/run-state";
import type { RunView, WorkflowView } from "@comp/ui/patterns/workflow/types";
import { type WorkflowLogView, WorkflowLogs } from "@comp/ui/patterns/workflow/workflow-logs";
import type { WorkflowRunOption } from "@comp/ui/patterns/workflow/types";
import { useState } from "react";
import { logEntries, runTimeline } from "./editor-model.ts";
import { paneStore, usePaneCollapsed } from "./pane-resize.ts";

export interface EditorLogsProps {
  readonly run: RunView | null;
  readonly view: WorkflowView;
  readonly runs: readonly WorkflowRunOption[];
  readonly runId: string | null;
  readonly onRunChange: (id: string) => void;
  readonly logView: WorkflowLogView;
  readonly onLogViewChange: (view: WorkflowLogView) => void;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  /** Stops the shown run. */
  readonly onStop?: (() => void) | undefined;
  readonly stopping?: boolean;
}

/**
 * The logs dock (spec 8.6): the shown run's waterfall or its lines, the run picker and collapse.
 * The dock's height and collapsed state live in cookies (`pane-resize.ts`); the view and the run
 * are in the URL. Clear view hides the lines so far for the selected run.
 */
export function EditorLogs({
  run,
  view,
  runs,
  runId,
  onRunChange,
  logView,
  onLogViewChange,
  selectedId,
  onSelect,
  onStop,
  stopping,
}: EditorLogsProps) {
  const collapsed = usePaneCollapsed("logs");
  // Clear view: lines up to this moment are hidden. Not linkable, so not in the URL.
  const [clear, setClear] = useState<{ runId: string | null; at: string } | null>(null);
  const clearedAt = clear?.runId === runId ? clear.at : null;
  const now = useSecondClock(run !== null && isLive(run.state));

  const entries = run
    ? logEntries(run, view).filter((entry) => clearedAt === null || entry.at > clearedAt)
    : [];

  const timeline = run ? runTimeline(run, view) : null;

  // The run's own word: "Running · 12s" from its start, "Succeeded · 4s" once it ended.
  const detail = run
    ? runWordDetail({ state: run.state, startedAt: run.startedAt, finishedAt: run.finishedAt }, now)
    : undefined;

  return (
    <WorkflowLogs
      entries={entries}
      runState={run?.state}
      runDetail={detail}
      view={logView}
      onViewChange={onLogViewChange}
      runs={runs}
      runId={runId}
      onRunChange={onRunChange}
      collapsed={collapsed}
      onToggle={() => paneStore.setCollapsed("logs", !collapsed)}
      onClear={() => setClear({ runId, at: new Date().toISOString() })}
      timeline={clearedAt === null ? timeline : null}
      steps={view.nodes}
      selectedId={selectedId}
      onSelect={onSelect}
      onStop={onStop}
      stopping={stopping}
    />
  );
}
