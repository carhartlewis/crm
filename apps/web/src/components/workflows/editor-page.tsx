import { EditorChatPane } from "./editor-chat-pane.tsx";
import locked from "@carbon/icons/es/locked/16.js";
import { carbonIcon } from "@comp/ui/components/icon";
import { Button } from "@comp/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@comp/ui/components/empty";
import { Sheet, SheetContent, SheetTitle } from "@comp/ui/components/sheet";
import { Skeleton } from "@comp/ui/components/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@comp/ui/components/tabs";
import { PageShell } from "@comp/ui/patterns/page-shell";
import { StatusBanner } from "@comp/ui/patterns/status-banner";
import { VisuallyHidden } from "@comp/ui/patterns/visually-hidden";
import type { WorkflowCanvasControls } from "@comp/ui/patterns/workflow/workflow-canvas";
import { integrationById } from "@comp/integrations";
import { eq, useLiveQuery } from "@tanstack/react-db";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { type CSSProperties, Suspense, useCallback, useRef, useState } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { connectionLogosQuery } from "../../lib/connections.ts";
import { useCreateSheet } from "../../lib/create-sheet.ts";
import { useRecordStack } from "../../lib/records.ts";
import {
  ariaKeyShortcuts,
  type Shortcut,
  shortcutKeys,
  shortcuts,
  toHotkey,
} from "../../lib/shortcuts.ts";
import {
  cancelRunMutation,
  workflowRunItemsCollection,
  workflowRunsCollection,
  workflowRunStepsCollection,
  workflowsCollection,
  workflowStepItemsCollection,
  workflowStepRunsCollection,
  workflowTriggersCollection,
  workflowVersionsCollection,
} from "../../lib/synced-workflows.ts";
import { browserSigninsCollection } from "../../lib/compliance/browser-signins.ts";
import {
  liveRun,
  runView,
  signinIdOf,
  workflowStatus,
  workflowView,
} from "../../lib/workflow-runs.ts";
import { useSignInAgain } from "../browser-signins/signin-lost-notifier.tsx";
import { useWritingView, writingStore } from "../../lib/workflow-writing.ts";
import { workflowChatQuery, workflowDetailQuery } from "../../lib/workflows.ts";
import { EditorHeader } from "./editor-header.tsx";
import { browserWidthStore, layoutParts, useEditorLayout } from "./editor-layout.ts";
import { EditorLogs } from "./editor-logs.tsx";
import {
  chatMode,
  type EditorWorkflow,
  editorWorkflow,
  presetBanner,
  runOptions,
  selectedStep,
  shownRunId,
} from "./editor-model.ts";
import { PaneHandle } from "./editor-pane-handle.tsx";
import { useEditorParams } from "./editor-params.ts";
import { EditorDetailLazy, preloadStepDetail, WorkflowCanvasLazy } from "./editor-preload.ts";
import {
  ArchiveConfirm,
  EditorCompare,
  EditorPublish,
  EditorVersions,
  PauseCheckConfirm,
  ResetConfirm,
} from "./editor-sheets.tsx";
import { PANES, useChatPaneWidth, usePaneCollapsed, usePaneSize } from "./pane-resize.ts";
import { PanelBoundary } from "./panel-boundary.tsx";
import { WorkflowChat } from "./workflow-chat.tsx";

const LockedIcon = carbonIcon(locked);

export interface WorkflowEditorProps {
  readonly workflowId: string;
  readonly userId: string;
  readonly workspaceId: string;
}

type EditorDialog = "publish" | "archive" | "reset" | "pause";

/** A zoom tool's hotkey for its tooltip, as `HotkeyTooltip` shows one. */
const zoomHotkey = (shortcut: Shortcut) => ({
  keys: shortcutKeys(shortcut),
  ariaKeyShortcuts: ariaKeyShortcuts(shortcut),
});

/** The zoom tools' hotkeys, read at render so the platform's key names apply. */
const zoomHotkeys = () => ({
  zoomIn: zoomHotkey(shortcuts.zoomIn),
  zoomOut: zoomHotkey(shortcuts.zoomOut),
  fit: zoomHotkey(shortcuts.fitView),
});

/** The canvas frame while its chunk loads: the same surface, so nothing jumps. */
function CanvasFallback() {
  return <div aria-busy className="size-full bg-muted/40" />;
}

/** The detail panel while its chunk loads. */
function DetailFallback() {
  return (
    <div aria-busy className="flex flex-col gap-3 p-4">
      <Skeleton className="h-8 w-40" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}

/**
 * The chat pane for a member who cannot change this workflow (spec 10.5): owners and admins change
 * system workflows. The canvas, runs and logs stay open to read.
 */
function ReadOnlyNote({ check }: { check: boolean }) {
  return (
    <Empty className="flex-1 select-none">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <LockedIcon />
        </EmptyMedia>
        <EmptyTitle>{check ? "A system check" : "A system workflow"}</EmptyTitle>
        <EmptyDescription>
          {check
            ? "Comp AI runs this check for the workspace. Owners and admins can pause it or add steps after it. Its runs show in the logs."
            : "Owners and admins can change it. Its runs show in the logs."}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** The editor before the workflow's row has synced: the page's frame, busy. */
function EditorFallback() {
  return (
    <PageShell contained width="full">
      <div aria-busy className="flex flex-col gap-3 p-4">
        <Skeleton className="h-8 w-60" />
        <Skeleton className="h-64 w-full" />
      </div>
    </PageShell>
  );
}

/**
 * The workflow editor (spec 8.2 to 8.7): the header in the title bar, then the agent chat on the
 * left and the workflow on the right (the canvas, the step detail docked beside it, the logs
 * under it). Below 64rem of its own width the two panes are tabs and the canvas stacks; below
 * 42rem the detail is a bottom sheet (ADR 0039). The view state is in the URL; the pane sizes are
 * in cookies.
 *
 * Everything it shows is synced (ADR 0042): the workflow row with its draft graph, its versions,
 * runs and triggers, and the run on screen with its outputs and logs. An edit by the agent, a
 * teammate or another tab shows as soon as its row syncs. Only what the server works out per
 * member (`canEdit`, a newer preset) comes from the detail read.
 */
export function WorkflowEditor(props: WorkflowEditorProps) {
  const { workflowId, userId, workspaceId } = props;
  const detail = useSuspenseQuery(workflowDetailQuery(userId, workspaceId, workflowId)).data;

  const row = useLiveQuery({
    query: (q) =>
      q
        .from({ workflow: workflowsCollection(workspaceId) })
        .where(({ workflow }) => eq(workflow.id, workflowId)),
  }).data?.[0];

  const versionRows =
    useLiveQuery({
      query: (q) =>
        q
          .from({ version: workflowVersionsCollection(workspaceId) })
          .where(({ version }) => eq(version.workflow_id, workflowId)),
    }).data ?? [];

  // The loader waits for the workflows' first sync, so the row is there unless it is gone.
  if (!row) return <EditorFallback />;

  return <EditorBody {...props} workflow={editorWorkflow(row, versionRows, detail)} />;
}

function EditorBody({
  workflowId,
  userId,
  workspaceId,
  workflow,
}: WorkflowEditorProps & { readonly workflow: EditorWorkflow }) {
  const chat = useSuspenseQuery(workflowChatQuery(userId, workspaceId, workflowId));
  const target = { userId, workspaceId, id: workflowId };

  const [params, setParams] = useEditorParams();
  const [dialog, setDialog] = useState<EditorDialog | null>(null);
  // Each Publish opens a fresh form and mutation.
  const [publishKey, setPublishKey] = useState(0);

  const [widthStore] = useState(browserWidthStore);
  const layout = useEditorLayout(widthStore);
  const parts = layoutParts(layout);

  const chatWidth = useChatPaneWidth();
  const detailWidth = usePaneSize("detail");
  const logsHeight = usePaneSize("logs");
  const logsCollapsed = usePaneCollapsed("logs");

  // The synced runs of this workflow, and the steps and batches of the run on the canvas.
  const runRows =
    useLiveQuery({
      query: (q) =>
        q
          .from({ run: workflowRunsCollection(workspaceId) })
          .where(({ run }) => eq(run.workflow_id, workflowId)),
    }).data ?? [];

  const triggerRows =
    useLiveQuery({
      query: (q) =>
        q
          .from({ trigger: workflowTriggersCollection(workspaceId) })
          .where(({ trigger }) => eq(trigger.workflow_id, workflowId)),
    }).data ?? [];

  const runId = shownRunId(runRows, params.run);

  const stepRows =
    useLiveQuery({
      query: (q) =>
        runId === null
          ? undefined
          : q
              .from({ step: workflowStepRunsCollection(workspaceId) })
              .where(({ step }) => eq(step.run_id, runId)),
    }).data ?? [];

  const itemRows =
    useLiveQuery({
      query: (q) =>
        runId === null
          ? undefined
          : q
              .from({ item: workflowStepItemsCollection(workspaceId) })
              .where(({ item }) => eq(item.run_id, runId)),
    }).data ?? [];

  // The run on screen with its outputs, logs and batch records, live: a running step's log and
  // output update as they are written. Until its first sync, the workspace's rows show its state.
  const runSteps = useLiveQuery({
    query: (q) =>
      runId === null ? undefined : q.from({ step: workflowRunStepsCollection(workspaceId, runId) }),
  });

  const runItems = useLiveQuery({
    query: (q) =>
      runId === null ? undefined : q.from({ item: workflowRunItemsCollection(workspaceId, runId) }),
  });

  const shownSteps = runSteps.isReady ? (runSteps.data ?? []) : stepRows;
  const shownItems = runItems.isReady ? (runItems.data ?? []) : itemRows;
  const batches = runItems.isReady ? (runItems.data ?? []) : [];

  const runRow = runRows.find((candidate) => candidate.id === runId);

  // The sign-ins a waiting capture step can name, and its Sign in button (ADR 0061).
  const signins =
    useLiveQuery({
      query: (q) => q.from({ signin: browserSigninsCollection(workspaceId) }),
    }).data ?? [];

  const signInAgain = useSignInAgain(userId, workspaceId);

  // Stop: no new step starts; a waiting step stops waiting.
  const stopRun = useMutation({
    ...cancelRunMutation,
    onSuccess: (canceled) => {
      if (!canceled) toast("The run had already ended.");
    },
    onError: (error) => toast.error(error.message),
  });

  const signInForStep = (key: string) => {
    // Only the open run's own rows carry `resume_state`.
    const row = (runSteps.data ?? []).find((candidate) => candidate.node_key === key);
    const signinId = signinIdOf(row?.resume_state);
    const signin = signins.find((candidate) => candidate.id === signinId);

    if (signin) signInAgain(signin);
  };

  // When the workflow was opened, for the trigger's "Next" line.
  const [openedAt] = useState(Date.now);
  const [timeZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const logos = useQuery(connectionLogosQuery(userId, workspaceId)).data;

  const savedView = workflowView(workflow.definition, {
    app: (connectionId) => ({
      name: integrationById(connectionId)?.name ?? connectionId,
      logo: logos?.[connectionId] ?? null,
    }),
    triggerRows,
    now: openedAt,
    timeZone,
    description: workflow.description,
    check: workflow.check,
  });

  const view = useWritingView(workflowId, savedView);

  const run = runRow
    ? runView({
        run: runRow,
        steps: shownSteps,
        items: shownItems,
        nodes: workflow.definition.nodes,
        runs: runRows,
        signins,
      })
    : null;

  const status = workflowStatus(workflow);
  const live = liveRun(runRows, workflowId) !== undefined;

  const step = selectedStep(view, params.step);
  const detailOpen = step !== undefined;

  // The canvas keys work only while no sheet or dialog is open, and while the canvas shows.
  const [create] = useCreateSheet();
  const records = useRecordStack();

  const overlay =
    params.versions !== null ||
    params.compare !== null ||
    dialog !== null ||
    create !== null ||
    records.entries.length > 0 ||
    (detailOpen && !parts.dockDetail);

  const workflowShown = parts.split || params.pane === "workflow";
  const keysEnabled = !overlay && workflowShown;

  const controls = useRef<WorkflowCanvasControls>(null);

  // Refit after the dock takes or releases space, keeping the live canvas and its focus.
  const fitAfterDockChange = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;

    const fit = () => controls.current?.fit();
    const frame = requestAnimationFrame(fit);

    return () => {
      cancelAnimationFrame(frame);
      requestAnimationFrame(fit);
    };
  }, []);

  const zoomKeys = { enabled: keysEnabled, preventDefault: true };

  useHotkeys(toHotkey(shortcuts.zoomIn), () => controls.current?.zoomIn(), zoomKeys, [keysEnabled]);
  useHotkeys(toHotkey(shortcuts.zoomOut), () => controls.current?.zoomOut(), zoomKeys, [
    keysEnabled,
  ]);
  useHotkeys(toHotkey(shortcuts.fitView), () => controls.current?.fit(), zoomKeys, [keysEnabled]);

  // The editor's frame: its width picks the layout; when the editor closes, its writing goes.
  const frameRef = useCallback(
    (node: HTMLDivElement | null) => {
      const stop = widthStore.ref(node);

      return () => {
        stop?.();
        writingStore.forget(workflowId);
      };
    },
    [widthStore, workflowId],
  );

  const banner = presetBanner(workflow);
  const canReset = workflow.system && workflow.canEdit;
  const mode = chatMode(workflow);

  const select = (id: string | null) => void setParams({ step: id });

  const detailPanel = step ? (
    <PanelBoundary what="the step" resetKey={step.key}>
      <Suspense fallback={<DetailFallback />}>
        <EditorDetailLazy
          userId={userId}
          workspaceId={workspaceId}
          workflowId={workflowId}
          step={step}
          run={run?.steps[step.key]}
          batches={batches}
          revision={workflow.draftRevision}
          tab={params.stepTab}
          onTabChange={(tab) => void setParams({ stepTab: tab })}
          onClose={() => select(null)}
        />
      </Suspense>
    </PanelBoundary>
  ) : null;

  // SAFETY: the keys are CSS custom properties (`--workflow-*`), which React sets as written.
  const vars = {
    [PANES.chat.cssVar]: `${chatWidth}px`,
    [PANES.detail.cssVar]: `${detailWidth}px`,
    [PANES.logs.cssVar]: `${logsCollapsed ? PANES.logs.collapsed : logsHeight}px`,
  } as CSSProperties;

  return (
    <PageShell contained width="full" className="@container">
      <EditorHeader
        userId={userId}
        workspaceId={workspaceId}
        workflow={workflow}
        status={status}
        live={live}
        onRunStarted={() => {
          if (params.run !== null) void setParams({ run: null });
        }}
        onPublish={() => {
          setPublishKey((key) => key + 1);
          setDialog("publish");
        }}
        onVersions={() => void setParams({ versions: "1" })}
        onArchive={() => setDialog("archive")}
        onPauseCheck={() => setDialog("pause")}
        onReset={() => setDialog("reset")}
      />
      <div className="-mx-(--page-pad) -mb-6 flex min-h-0 flex-1 flex-col md:-mb-10">
        {banner && (
          <StatusBanner
            label="Preset update"
            lead={banner.lead}
            detail={banner.detail}
            actions={
              canReset ? (
                <>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => void setParams({ compare: "1" })}
                  >
                    Compare
                  </Button>
                  <Button size="xs" variant="outline" onClick={() => setDialog("reset")}>
                    Reset to default
                  </Button>
                </>
              ) : undefined
            }
          />
        )}
        <div
          ref={frameRef}
          data-slot="workflow-editor"
          data-pane-frame=""
          data-layout={layout}
          style={vars}
          className="flex min-h-0 flex-1 flex-col"
        >
          {!parts.split && (
            <div className="flex shrink-0 justify-center border-b px-4 py-2 select-none">
              <Tabs
                value={params.pane}
                onValueChange={(pane: "chat" | "workflow") => void setParams({ pane })}
              >
                <TabsList>
                  <TabsTrigger value="chat">Chat</TabsTrigger>
                  <TabsTrigger value="workflow">Workflow</TabsTrigger>
                </TabsList>
              </Tabs>
            </div>
          )}
          <div className="flex min-h-0 flex-1">
            <EditorChatPane
              split={parts.split}
              visible={parts.split || params.pane === "chat"}
              label="Chat with the workflow agent"
              openLabel="Open workflow chat"
            >
              {mode === "read-only" ? (
                <ReadOnlyNote check={workflow.check !== null} />
              ) : (
                <WorkflowChat
                  name={workflow.name}
                  selectedStep={step?.name}
                  workflowId={workflowId}
                  userId={userId}
                  workspaceId={workspaceId}
                  history={chat.data}
                  check={mode === "add-after-check"}
                />
              )}
            </EditorChatPane>
            <section
              aria-label="Workflow"
              data-slot="workflow-pane"
              hidden={!workflowShown}
              className="flex min-h-0 min-w-0 flex-1 flex-col"
            >
              <div className="flex min-h-0 flex-1">
                <div
                  ref={writingStore.settleRef(workflowId, workflow.draftRevision)}
                  className="relative min-h-0 min-w-0 flex-1"
                >
                  {/* A hidden pane has no size to fit; the canvas mounts when it shows. */}
                  {workflowShown && (
                    <PanelBoundary what="the canvas" resetKey={workflowId}>
                      <Suspense fallback={<CanvasFallback />}>
                        <WorkflowCanvasLazy
                          view={view}
                          run={run}
                          selectedId={params.step}
                          onSelect={select}
                          onOpen={() =>
                            document
                              .querySelector<HTMLElement>(
                                '[data-slot="workflow-step-detail"] [role="tab"][aria-selected="true"]',
                              )
                              ?.focus()
                          }
                          onEscape={() => select(null)}
                          stacked={parts.stacked}
                          keysEnabled={keysEnabled}
                          controlsRef={controls}
                          zoomHotkeys={zoomHotkeys()}
                          onStepIntent={preloadStepDetail}
                          onWaitAction={signInForStep}
                        />
                      </Suspense>
                    </PanelBoundary>
                  )}
                </div>
                {detailOpen && parts.dockDetail && (
                  <>
                    <PaneHandle pane="detail" label="Resize the step detail" />
                    <div
                      ref={fitAfterDockChange}
                      className="min-h-0 w-(--workflow-detail-width) shrink-0"
                    >
                      {detailPanel}
                    </div>
                  </>
                )}
              </div>
              <PaneHandle pane="logs" label="Resize the logs" />
              <div className="h-(--workflow-logs-height) max-h-7/10 min-h-0 shrink-0 overflow-hidden">
                <EditorLogs
                  run={run}
                  view={view}
                  runs={runOptions(runRows, timeZone)}
                  runId={runId}
                  onRunChange={(id) => void setParams({ run: id })}
                  logView={params.logs}
                  onLogViewChange={(logs) => void setParams({ logs })}
                  selectedId={params.step}
                  onSelect={select}
                  onStop={
                    runId === null
                      ? undefined
                      : () => stopRun.mutate({ id: workflowId, workspaceId, runId })
                  }
                  stopping={stopRun.isPending}
                />
              </div>
            </section>
          </div>
        </div>
      </div>
      <Sheet
        open={detailOpen && !parts.dockDetail}
        onOpenChange={(open) => {
          if (!open) select(null);
        }}
      >
        <SheetContent side="bottom" showCloseButton={false} className="h-4/5">
          <VisuallyHidden>
            <SheetTitle>{step?.name || "Step"}</SheetTitle>
          </VisuallyHidden>
          {!parts.dockDetail && detailPanel}
        </SheetContent>
      </Sheet>
      <EditorVersions
        target={target}
        activeVersionId={workflow.activeVersionId}
        canRestore={workflow.canEdit}
        open={params.versions !== null}
        onOpenChange={(open) => void setParams({ versions: open ? "1" : null })}
      />
      {workflow.system && (
        <EditorCompare
          target={target}
          revision={workflow.draftRevision}
          canReset={canReset}
          onReset={() => setDialog("reset")}
          open={params.compare !== null}
          onOpenChange={(open) => void setParams({ compare: open ? "1" : null })}
        />
      )}
      <EditorPublish
        key={publishKey}
        target={target}
        workflow={workflow}
        view={view}
        open={dialog === "publish"}
        onOpenChange={(open) => setDialog(open ? "publish" : null)}
      />
      <ArchiveConfirm
        target={target}
        open={dialog === "archive"}
        onOpenChange={(open) => setDialog(open ? "archive" : null)}
      />
      {workflow.check !== null && workflow.canEdit && (
        <PauseCheckConfirm
          target={target}
          name={workflow.name}
          presetKey={workflow.presetKey}
          open={dialog === "pause"}
          onOpenChange={(open) => setDialog(open ? "pause" : null)}
        />
      )}
      {canReset && (
        <ResetConfirm
          target={target}
          check={workflow.check !== null}
          open={dialog === "reset"}
          onOpenChange={(open) => setDialog(open ? "reset" : null)}
          onDone={() => void setParams({ compare: null })}
        />
      )}
    </PageShell>
  );
}
