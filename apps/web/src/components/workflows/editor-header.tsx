import arrowLeft from "@carbon/icons/es/arrow--left/16.js";
import checkmark from "@carbon/icons/es/checkmark/16.js";
import overflowMenu from "@carbon/icons/es/overflow-menu--horizontal/16.js";
import pause from "@carbon/icons/es/pause/16.js";
import play from "@carbon/icons/es/play/16.js";
import recentlyViewed from "@carbon/icons/es/recently-viewed/16.js";
import warning from "@carbon/icons/es/warning/16.js";
import { Badge } from "@crm/ui/components/badge";
import { Button } from "@crm/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@crm/ui/components/dropdown-menu";
import { carbonIcon } from "@crm/ui/components/icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@crm/ui/components/tooltip";
import { PageShellActions, PageShellHeading } from "@crm/ui/patterns/page-shell";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactElement, useState } from "react";
import { toast } from "sonner";
import { WorkspacePageHeader } from "../shell/page-header.tsx";
import {
  runWorkflowMutation,
  setWorkflowStatusMutation,
  type WorkflowStatusAction,
} from "../../lib/synced-workflows.ts";
import { SUSPENDED_WORDS, type WorkflowStatus } from "../../lib/workflow-runs.ts";
import type { WorkflowDetail } from "../../lib/workflows.ts";
import {
  manualFields,
  PUBLISH_LABELS,
  publishState,
  runNowBlock,
  statusActions,
} from "./editor-model.ts";
import { RunInputDialog } from "./editor-run-input.tsx";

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
  readonly detail: WorkflowDetail;
  readonly status: WorkflowStatus;
  /** A run of this workflow is queued, running or waiting. */
  readonly live: boolean;
  /** A run started: show it on the canvas. */
  readonly onRunStarted: (runId: string) => void;
  readonly onPublish: () => void;
  readonly onVersions: () => void;
  /** A pointer entered or focus reached Versions: warm its list. */
  readonly onVersionsIntent: () => void;
  /** Archive asks first; the editor owns the dialog. */
  readonly onArchive: () => void;
}

/** A disabled control in a tooltip that says why: the span takes the pointer the button drops. */
function Why({ reason, children }: { reason: string | null; children: ReactElement }) {
  if (reason === null) return children;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a disabled button takes no focus; the wrapper keeps its reason reachable by keyboard.
          <span className="inline-flex" tabIndex={0} aria-label={reason} />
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
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the reason is in a tooltip; focus lets a keyboard reach it.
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
  detail,
  status,
  live,
  onRunStarted,
  onPublish,
  onVersions,
  onVersionsIntent,
  onArchive,
}: EditorHeaderProps) {
  const target = { userId, workspaceId, id: detail.id };

  // The label never changes to "Running": the run's state shows on the canvas and in the logs.
  const [asking, setAsking] = useState(false);
  const fields = manualFields(detail.definition);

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
    onError: (error) => toast.error(error.message),
  });

  const blocked = runNowBlock(detail, live);
  const publish = publishState(detail);
  const labels = PUBLISH_LABELS[publish];

  const publishBlock = detail.canEdit
    ? null
    : "Only owners and admins can change a system workflow.";

  const actions = detail.canEdit ? statusActions(status.key) : [];

  return (
    <WorkspacePageHeader>
      <PageShellHeading>
        <div className="col-start-1 row-start-1 flex min-w-0 items-center gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Back to Workflows"
            className="group/back app-region-no-drag"
            render={<Link to="/workflows" />}
          >
            <BackIcon className="transition-transform group-hover/back:-translate-x-0.5" />
          </Button>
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
              {detail.name || "Untitled workflow"}
            </h1>
          </nav>
          <StatusWord status={status} reason={detail.suspendedReason} />
          {detail.system && (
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
            onClick={() =>
              fields.length > 0 ? setAsking(true) : run.mutate({ workspaceId, id: detail.id })
            }
          >
            <PlayIcon />
            Run now
          </Button>
        </Why>
        <RunInputDialog
          open={asking}
          onOpenChange={setAsking}
          workflowName={detail.name}
          fields={fields}
          onRun={async (input) => {
            await run.mutateAsync({ workspaceId, id: detail.id, input });
          }}
        />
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
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Versions"
                onClick={onVersions}
                onPointerEnter={onVersionsIntent}
                onFocus={onVersionsIntent}
              />
            }
          >
            <VersionsIcon />
          </TooltipTrigger>
          <TooltipContent>Versions</TooltipContent>
        </Tooltip>
        {actions.length > 0 && (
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
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </PageShellActions>
    </WorkspacePageHeader>
  );
}
