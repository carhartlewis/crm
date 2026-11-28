import { runDetail as runWordDetail } from "@crm/ui/patterns/workflow/run-state";
import type { RunView, WorkflowView } from "@crm/ui/patterns/workflow/types";
import { type WorkflowLogView, WorkflowLogs } from "@crm/ui/patterns/workflow/workflow-logs";
import type { WorkflowRunOption } from "@crm/ui/patterns/workflow/types";
import { useState } from "react";
import { logEntries, runTimeline } from "./editor-model.ts";
import { paneStore, useLogsCollapsed } from "./pane-resize.ts";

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
  /** The shared second clock, for live words. */
  readonly now: number;
}

/**
 * The logs dock (spec 8.6): the shown run's waterfall or its lines, the run picker and collapse.
 * The dock's height and collapsed state live in cookies (`pane-resize.ts`); the view and the run
 * are in the URL. Clear view hides the lines so far; remount it (`key`) for another run.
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
  now,
}: EditorLogsProps) {
  const collapsed = useLogsCollapsed();
  // Clear view: lines up to this moment are hidden. Not linkable, so not in the URL.
  const [clearedAt, setClearedAt] = useState<string | null>(null);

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
      onToggle={() => paneStore.setCollapsed(!collapsed)}
      onClear={() => setClearedAt(new Date().toISOString())}
      timeline={clearedAt === null ? timeline : null}
      steps={view.nodes}
      selectedId={selectedId}
      onSelect={onSelect}
    />
  );
}
