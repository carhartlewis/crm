import arrowLeft from "@carbon/icons/es/arrow--left/16.js";
import checkmark from "@carbon/icons/es/checkmark/16.js";
import overflowMenu from "@carbon/icons/es/overflow-menu--horizontal/16.js";
import pause from "@carbon/icons/es/pause/16.js";
import play from "@carbon/icons/es/play/16.js";
import recentlyViewed from "@carbon/icons/es/recently-viewed/16.js";
import warning from "@carbon/icons/es/warning/16.js";
import { Badge } from "@comp/ui/components/badge";
import { Button, buttonVariants } from "@comp/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@comp/ui/components/dropdown-menu";
import { carbonIcon } from "@comp/ui/components/icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@comp/ui/components/tooltip";
import { preloadable } from "@comp/ui/lib/preloadable";
import { PageShellActions, PageShellHeading } from "@comp/ui/patterns/page-shell";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactElement, Suspense, useState } from "react";
import { toast } from "sonner";
import { WorkspacePageHeader } from "../shell/page-header.tsx";
import {
  runWorkflowMutation,
  setWorkflowStatusMutation,
  type WorkflowStatusAction,
} from "../../lib/synced-workflows.ts";
import { SUSPENDED_WORDS, type WorkflowStatus } from "../../lib/workflow-runs.ts";
import {
  canResetCheck,
  type EditorWorkflow,
  manualFields,
  PUBLISH_LABELS,
  publishState,
  runNowBlock,
  statusActions,
} from "./editor-model.ts";
import type { RunInputDialogProps } from "./editor-run-input.tsx";

// Rarely used, and it brings the record pickers: loaded when Run now is pointed at or pressed.
const RunInputDialog = preloadable<RunInputDialogProps>(() =>
  import("./editor-run-input.tsx").then((module) => ({ default: module.RunInputDialog })),
);

const BackIcon = carbonIcon(arrowLeft);
const CheckIcon = carbonIcon(checkmark);
const MenuIcon = carbonIcon(overflowMenu);
const PauseIcon = carbonIcon(pause);
const PlayIcon = carbonIcon(play);
const VersionsIcon = carbonIcon(recentlyViewed);
const WarningIcon = carbonIcon(warning);

const ACTION_WORDS: Readonly<Record<WorkflowStatusAction, string>> = {
  pause: "Pause",
  resume: "Resume",
  archive: "Archive…",
};

export interface EditorHeaderProps {
  readonly userId: string;
  readonly workspaceId: string;
  readonly workflow: EditorWorkflow;
  readonly status: WorkflowStatus;
  /** A run of this workflow is queued, running or waiting. */
  readonly live: boolean;
  /** A run started: show it on the canvas. */
  readonly onRunStarted: (runId: string) => void;
  readonly onPublish: () => void;
  readonly onVersions: () => void;
  /** Archive asks first; the editor owns the dialog. */
  readonly onArchive: () => void;
  /** Pausing a check warns first that its work stops (spec 10.3); the editor owns the dialog. */
  readonly onPauseCheck: () => void;
  /** Reset a changed check to its preset: the added steps go (spec 10.5). */
  readonly onReset: () => void;
}

/**
 * A control in a tooltip that says why it is disabled: the span takes the pointer the button
 * drops. The span and tooltip always render, so the button never remounts (and the header never
 * jumps) when the reason comes and goes, as it does when a run starts and ends.
 */
function Why({ reason, children }: { reason: string | null; children: ReactElement }) {
  return (
    <Tooltip disabled={reason === null}>
      <TooltipTrigger
        render={
          <span
            className="inline-flex"
            tabIndex={reason === null ? undefined : 0}
            aria-label={reason ?? undefined}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{reason}</TooltipContent>
    </Tooltip>
  );
}

/** Why a suspended workflow stopped, in words. */
function suspendedWords(reason: string | null): string {
  return (
    Object.entries(SUSPENDED_WORDS).find(([key]) => key === reason)?.[1] ??
    "Suspended. Resume it to run it again."
  );
}

/** The status word; a suspended workflow says why in a tooltip. */
function StatusWord({ status, reason }: { status: WorkflowStatus; reason: string | null }) {
  const word = (
    <>
      {status.key === "paused" && <PauseIcon />}
      {status.key === "suspended" && <WarningIcon />}
      {status.word}
    </>
  );

  const className = "flex shrink-0 items-center gap-1 text-sm text-muted-foreground";

  if (status.key !== "suspended") return <span className={className}>{word}</span>;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- keyboard users can focus the status to read the suspension reason.
          <span className={`app-region-no-drag ${className}`} tabIndex={0} />
        }
      >
        {word}
      </TooltipTrigger>
      <TooltipContent>{suspendedWords(reason)}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The editor's header in the window's title bar (spec 8.2): back and the breadcrumb, the status
 * word, the System badge, Run now, Publish, Versions and the `…` menu.
 */
export function EditorHeader({
  userId,
  workspaceId,
  workflow,
  status,
  live,
  onRunStarted,
  onPublish,
  onVersions,
  onArchive,
  onPauseCheck,
  onReset,
}: EditorHeaderProps) {
  const target = { userId, workspaceId, id: workflow.id };

  // The label never changes to "Running": the run's state shows on the canvas and in the logs.
  const [asking, setAsking] = useState(false);
  // Mounted from the first ask on, so the dialog keeps its close animation.
  const [asked, setAsked] = useState(false);
  const fields = manualFields(workflow.definition);

  const run = useMutation({
    ...runWorkflowMutation,
    onSuccess: ({ runId, existing }) => {
      setAsking(false);
      onRunStarted(runId);

      if (existing) toast.info("This workflow was already running. The logs show that run.");
    },
    onError: (error) => toast.error(error.message),
  });

  const setStatus = useMutation({
    ...setWorkflowStatusMutation,
    onSuccess: (_, { action }) => {
      // A resumed check runs what waited while it was paused, then rebuilds (spec 10.3).
      if (action === "resume" && workflow.check !== null)
        toast.success("Resumed. It catches up on what happened while it was paused.");
    },
    onError: (error) => toast.error(error.message),
  });

  const blocked = runNowBlock(workflow, live);
  const publish = publishState(workflow);
  const labels = PUBLISH_LABELS[publish];

  const publishBlock = workflow.canEdit
    ? null
    : "Only owners and admins can change a system workflow.";

  const actions = workflow.canEdit ? statusActions(status.key, workflow.check !== null) : [];
  const resettable = canResetCheck(workflow);

  return (
    <WorkspacePageHeader>
      <PageShellHeading>
        <div className="col-start-1 row-start-1 flex min-w-0 items-center gap-2">
          <Link
            to="/workflows"
            aria-label="Back to Workflows"
            className={buttonVariants({
              variant: "ghost",
              size: "icon-sm",
              className: "group/back app-region-no-drag",
            })}
          >
            <BackIcon className="transition-transform group-hover/back:-translate-x-0.5" />
          </Link>
          <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5">
            <Link
              to="/workflows"
              className="app-region-no-drag shrink-0 text-sm text-muted-foreground hover:text-foreground"
            >
              Workflows
            </Link>
            <span aria-hidden className="shrink-0 text-sm text-muted-foreground">
              /
            </span>
            <h1 className="min-w-0 truncate text-sm font-medium select-text">
              {workflow.name || "Untitled workflow"}
            </h1>
          </nav>
          <StatusWord status={status} reason={workflow.suspendedReason} />
          {workflow.system && (
            <Badge variant="outline" className="shrink-0">
              System
            </Badge>
          )}
        </div>
      </PageShellHeading>
      <PageShellActions className="app-region-no-drag flex-nowrap">
        <Why reason={run.isPending ? null : blocked}>
          <Button
            variant="outline"
            size="sm"
            loading={run.isPending}
            disabled={blocked !== null}
            onPointerEnter={fields.length > 0 ? RunInputDialog.preload : undefined}
            onFocus={fields.length > 0 ? RunInputDialog.preload : undefined}
            onClick={() => {
              if (fields.length === 0) return run.mutate({ workspaceId, id: workflow.id });

              setAsked(true);
              setAsking(true);
            }}
          >
            <PlayIcon />
            Run now
          </Button>
        </Why>
        {asked && (
          <Suspense fallback={null}>
            <RunInputDialog
              open={asking}
              onOpenChange={setAsking}
              workflowName={workflow.name}
              workspaceId={workspaceId}
              fields={fields}
              onRun={async (input) => {
                await run.mutateAsync({ workspaceId, id: workflow.id, input });
              }}
            />
          </Suspense>
        )}
        <Why reason={publish === "published" ? null : publishBlock}>
          {publish === "published" ? (
            <Button variant="outline" size="sm" disabled>
              <CheckIcon />
              <span className="wide-only">{labels.label}</span>
              <span className="narrow-only">{labels.short}</span>
            </Button>
          ) : (
            <Button size="sm" disabled={publishBlock !== null} onClick={onPublish}>
              <span className="wide-only">{labels.label}</span>
              <span className="narrow-only">{labels.short}</span>
            </Button>
          )}
        </Why>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button variant="ghost" size="icon-sm" aria-label="Versions" onClick={onVersions} />
            }
          >
            <VersionsIcon />
          </TooltipTrigger>
          <TooltipContent>Versions</TooltipContent>
        </Tooltip>
        {(actions.length > 0 || resettable) && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button variant="ghost" size="icon-sm" aria-label="Workflow options" />}
            >
              <MenuIcon />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {actions.map((action) =>
                action === "archive" ? (
                  <Fragment key={action}>
                    {actions.length > 1 && <DropdownMenuSeparator />}
                    <DropdownMenuItem onClick={onArchive}>{ACTION_WORDS.archive}</DropdownMenuItem>
                  </Fragment>
                ) : action === "pause" && workflow.check !== null ? (
                  <DropdownMenuItem key={action} onClick={onPauseCheck}>
                    Pause…
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem
                    key={action}
                    disabled={setStatus.isPending}
                    onClick={() => setStatus.mutate({ ...target, action })}
                  >
                    {ACTION_WORDS[action]}
                  </DropdownMenuItem>
                ),
              )}
              {resettable && (
                <>
                  {actions.length > 0 && <DropdownMenuSeparator />}
                  <DropdownMenuItem onClick={onReset}>Reset to default…</DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </PageShellActions>
    </WorkspacePageHeader>
  );
}
