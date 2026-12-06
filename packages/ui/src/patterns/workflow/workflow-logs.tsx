import chevronDown from "@carbon/icons/es/chevron--down/16.js";
import chevronRight from "@carbon/icons/es/chevron--right/16.js";
import erase from "@carbon/icons/es/erase/16.js";
import stop from "@carbon/icons/es/stop--filled/16.js";
import { cn } from "../../lib/utils";
import { Button } from "../../components/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../../components/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../../components/dropdown-menu";
import { Icon } from "../../components/icon";
import { SelectField } from "../../components/select-field";
import { Tabs, TabsList, TabsTrigger } from "../../components/tabs";
import { WORKFLOW_COPY } from "./copy";
import { RunIcon, RunMark } from "./run-mark";
import { isPending, type RunDetail } from "./run-state";
import { stepErrorText } from "./step-error";
import type {
  NodeRunState,
  WorkflowLogEntry,
  WorkflowRunOption,
  WorkflowRunTimeline,
  WorkflowStepView,
} from "./types";
import { WorkflowTimeline } from "./workflow-timeline";

// The logs dock at the bottom of the workflow pane (spec 8.6), ported from
// comp-neo's workflow-logs.tsx. The app owns its height, its rail and the URL
// state (`?logs=`, `?run=`); this draws the `h-11` header and the body: a
// waterfall of the run, or one line per event. New lines arrive at the bottom
// and the list stays anchored there (a reversed column, not a scroll effect).

export const WORKFLOW_LOG_VIEWS = ["timeline", "list"] as const;

export type WorkflowLogView = (typeof WORKFLOW_LOG_VIEWS)[number];

const TIME = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

function clockTime(value: string): string {
  const at = Date.parse(value);

  return Number.isNaN(at) ? "" : TIME.format(at);
}

function Block({ label, children }: { label: string; children: string }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <span className="text-xs text-muted-foreground select-none">{label}</span>
      <pre className="max-h-48 min-w-0 overflow-auto rounded-md bg-muted px-2.5 py-2 font-mono text-xs whitespace-pre-wrap break-words select-text">
        {children}
      </pre>
    </div>
  );
}

function LogLine({ entry }: { entry: WorkflowLogEntry }) {
  const error = entry.error ? stepErrorText(entry.error) : undefined;
  const detail = entry.input || entry.output || entry.error || entry.log;

  const summary = (
    <>
      <span className="w-18 shrink-0 font-mono text-xs text-muted-foreground tabular-nums select-text">
        {clockTime(entry.at)}
      </span>
      <span className="w-40 shrink-0 truncate text-label font-medium select-text">
        {entry.step}
      </span>
      <span className="w-24 shrink-0 text-muted-foreground">
        <RunMark state={entry.state} />
      </span>
      <span
        className={cn(
          "flex min-w-0 flex-1 items-center gap-1 text-label select-text",
          error ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {error ? (
          <RunIcon state={entry.state === "outcome_unknown" ? "outcome_unknown" : "failed"} />
        ) : null}
        <span className="truncate">{error ?? entry.message}</span>
      </span>
    </>
  );

  if (!detail)
    return (
      <li className="flex min-h-8 items-center gap-3 px-4" data-status={entry.state}>
        <span className="size-3.5 shrink-0" />
        {summary}
      </li>
    );

  return (
    <li data-status={entry.state}>
      <Collapsible>
        <CollapsibleTrigger className="group/log flex min-h-8 w-full items-center gap-3 rounded-md px-4 text-left outline-none transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
          <Icon
            icon={chevronRight}
            className="size-3.5 text-muted-foreground transition-transform group-data-panel-open/log:rotate-90 motion-reduce:transition-none"
            data-slot="workflow-log-chevron"
          />
          {summary}
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="flex flex-wrap gap-3 px-4 pt-1 pb-3 pl-11">
            {entry.input ? <Block label={WORKFLOW_COPY.input}>{entry.input}</Block> : null}
            {entry.output ? <Block label={WORKFLOW_COPY.output}>{entry.output}</Block> : null}
            {entry.log ? <Block label={WORKFLOW_COPY.logTail}>{entry.log}</Block> : null}
            {error ? <Block label={WORKFLOW_COPY.error}>{error}</Block> : null}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

function RunPicker({
  runs,
  runId,
  onRunChange,
}: {
  runs: readonly WorkflowRunOption[];
  runId: string | null | undefined;
  onRunChange: (id: string) => void;
}) {
  const current = runs.find((option) => option.id === runId) ?? runs[0];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <SelectField
            aria-label={WORKFLOW_COPY.runPicker}
            className="h-7 w-auto max-w-64 text-xs"
          />
        }
      >
        {current?.label}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          onValueChange={(value: string) => onRunChange(value)}
          value={current?.id}
        >
          {runs.map((option) => (
            <DropdownMenuRadioItem key={option.id} value={option.id}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const NO_STEPS: readonly WorkflowStepView[] = [];

/** The dock: "Logs" and the run's mark, the view tabs, the run picker, Clear view and collapse. */
export function WorkflowLogs({
  entries,
  runState,
  runDetail,
  view,
  onViewChange,
  runs,
  runId,
  onRunChange,
  collapsed,
  onToggle,
  onClear,
  timeline,
  steps = NO_STEPS,
  selectedId,
  onSelect,
  onStop,
  stopping = false,
}: {
  entries: readonly WorkflowLogEntry[];
  /** The shown run's state, for the header mark. None before the first run. */
  runState?: NodeRunState;
  runDetail?: RunDetail;
  view: WorkflowLogView;
  onViewChange: (view: WorkflowLogView) => void;
  /** Runs, newest first. The picker shows with two or more. */
  runs?: readonly WorkflowRunOption[];
  /** The shown run; the newest by default. */
  runId?: string | null;
  onRunChange?: (id: string) => void;
  collapsed: boolean;
  onToggle: () => void;
  onClear?: () => void;
  /** The shown run's steps with their times, for the waterfall. */
  timeline?: WorkflowRunTimeline | null;
  /** The canvas's steps, for the waterfall's tiles. */
  steps?: readonly WorkflowStepView[];
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  /** Stops the shown run while it is queued, running or waiting. */
  onStop?: () => void;
  /** The stop is on its way. */
  stopping?: boolean;
}) {
  const waterfall =
    timeline !== null &&
    timeline !== undefined &&
    timeline.rows.length > 0 &&
    (entries.length > 0 || Boolean(timeline.queuedAt && timeline.running));

  const showTimeline = waterfall && view === "timeline";

  return (
    <section
      aria-label={WORKFLOW_COPY.logs}
      className="flex size-full min-h-0 flex-col bg-background"
      data-slot="workflow-logs"
    >
      <header className="flex h-11 shrink-0 items-center gap-3 px-4 select-none">
        <h2 className="text-sm font-medium">{WORKFLOW_COPY.logs}</h2>
        {runState ? <RunMark detail={runDetail} state={runState} /> : null}
        {runState && onStop && isPending(runState) ? (
          <Button disabled={stopping} onClick={onStop} size="xs" variant="outline">
            <Icon icon={stop} data-icon="inline-start" />
            {stopping ? WORKFLOW_COPY.stoppingRun : WORKFLOW_COPY.stopRun}
          </Button>
        ) : null}
        <div className="ml-auto flex min-w-0 items-center gap-1">
          {waterfall ? (
            <Tabs onValueChange={(value: WorkflowLogView) => onViewChange(value)} value={view}>
              <TabsList aria-label={WORKFLOW_COPY.logsView}>
                <TabsTrigger value="timeline">{WORKFLOW_COPY.timeline}</TabsTrigger>
                <TabsTrigger value="list">{WORKFLOW_COPY.list}</TabsTrigger>
              </TabsList>
            </Tabs>
          ) : null}
          {runs && runs.length > 1 && onRunChange ? (
            <RunPicker onRunChange={onRunChange} runId={runId} runs={runs} />
          ) : null}
          {onClear ? (
            <Button
              aria-label={WORKFLOW_COPY.clearView}
              disabled={entries.length === 0}
              onClick={onClear}
              size="icon-sm"
              variant="ghost"
            >
              <Icon icon={erase} />
            </Button>
          ) : null}
          <Button
            aria-expanded={!collapsed}
            aria-label={collapsed ? WORKFLOW_COPY.showLogs : WORKFLOW_COPY.hideLogs}
            onClick={onToggle}
            size="icon-sm"
            variant="ghost"
          >
            <Icon
              icon={chevronDown}
              className={cn(
                "transition-transform duration-150 motion-reduce:transition-none",
                collapsed && "rotate-180",
              )}
              data-slot="workflow-logs-chevron"
            />
          </Button>
        </div>
      </header>
      {collapsed ? null : !waterfall && entries.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center pb-6 text-sm text-muted-foreground select-none">
          {WORKFLOW_COPY.noLogs}
        </div>
      ) : showTimeline && timeline ? (
        <WorkflowTimeline
          onSelect={onSelect}
          selectedId={selectedId}
          steps={steps}
          timeline={timeline}
        />
      ) : (
        <ul className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto border-t pb-2">
          {entries.toReversed().map((entry) => (
            <LogLine entry={entry} key={entry.id} />
          ))}
        </ul>
      )}
    </section>
  );
}
