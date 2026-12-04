import pause16 from "@carbon/icons/es/pause/16.js";
import warning16 from "@carbon/icons/es/warning/16.js";
import { Badge } from "@comp/ui/components/badge";
import { DropdownMenuItem } from "@comp/ui/components/dropdown-menu";
import { carbonIcon } from "@comp/ui/components/icon";
import { ConfirmDialog } from "@comp/ui/patterns/confirm-dialog";
import { BulkActionsMenu } from "@comp/ui/patterns/data-table/bulk-actions";
import { DataTable, type DataTableColumn } from "@comp/ui/patterns/data-table/data-table";
import { createListSearchParams } from "@comp/ui/patterns/data-table/list-search-params";
import { CountCell, TextCell } from "@comp/ui/patterns/data-table/table-cells";
import { useListTable } from "@comp/ui/patterns/data-table/use-list-table";
import { RecordRowMenu } from "@comp/ui/patterns/record-sheet/record-sheet";
import { RunIcon } from "@comp/ui/patterns/workflow/run-mark";
import { RUN_STATE } from "@comp/ui/patterns/workflow/run-state";
import { useLiveQuery } from "@tanstack/react-db";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { checkPauseWarning } from "../../lib/check-warnings.ts";
import { useCreateSheet } from "../../lib/create-sheet.ts";
import { useMinuteClock } from "../../lib/minute-clock.ts";
import { relativeTime } from "../../lib/record-format.ts";
import { useRecordRuns } from "../../lib/record-runs.ts";
import { useRecordStack } from "../../lib/records.ts";
import { isManager } from "../../lib/roles.ts";
import {
  bulkWorkflowsMutation,
  setWorkflowStatusMutation,
  type WorkflowStatusAction,
  workflowRunsCollection,
  workflowsCollection,
  workflowTriggersCollection,
} from "../../lib/synced-workflows.ts";
import {
  actionIds,
  archiveTitle,
  bulkActions,
  bulkMessage,
  listedRows,
  pauseConfirm,
  rowActions,
  statusRank,
  type WorkflowListRow,
  workflowHref,
  workflowListRows,
} from "../../lib/workflow-list.ts";
import { nextRunWords } from "../../lib/workflow-runs.ts";
import { useWorkspaceMembers } from "../../lib/workspace-directory.ts";
import { preloadWorkflowCanvas } from "./editor-preload.ts";
import { noPosition, type ListPosition, useListKeys } from "../records/use-list-keys.ts";

const PauseIcon = carbonIcon(pause16);
const WarningIcon = carbonIcon(warning16);

type Facet = "status";

type Column = "name" | "system" | "triggers" | "status" | "lastRun" | "nextRun" | "failures";

const SEARCH_PARAMS = createListSearchParams<never, Facet>({
  defaultSort: "name",
  defaultDir: "asc",
  facetIds: ["status"],
});

const STATUS_FACET = {
  id: "status",
  label: "Status",
  options: [
    { value: "active", label: "Active" },
    { value: "paused", label: "Paused" },
    { value: "suspended", label: "Suspended" },
    { value: "draft", label: "Draft" },
  ],
};

/** The workflow's status: a mark for paused and suspended, and the word, muted (spec 8.2). */
function StatusCell({ row }: { row: WorkflowListRow }) {
  const Icon =
    row.status.key === "paused" ? PauseIcon : row.status.key === "suspended" ? WarningIcon : null;

  return (
    <span className="flex min-w-0 items-center gap-1 text-muted-foreground">
      {Icon ? <Icon aria-hidden className="size-3.5 shrink-0" /> : null}
      <span className="truncate">{row.status.word}</span>
    </span>
  );
}

/** The newest run as the 8.1 mark and word, with when it started, muted. Never a tone dot. */
function LastRunCell({ row, now }: { row: WorkflowListRow; now: number }) {
  if (!row.lastRun) return <TextCell>{null}</TextCell>;

  return (
    <span className="flex min-w-0 items-center gap-1 text-muted-foreground tabular-nums">
      <RunIcon className="shrink-0" state={row.lastRun.state} />
      <span className="truncate">
        {`${RUN_STATE[row.lastRun.state].word} · ${relativeTime(row.lastRun.at, now) ?? ""}`}
      </span>
    </span>
  );
}

function workflowColumns(now: number): DataTableColumn<WorkflowListRow, Column>[] {
  return [
    {
      id: "name",
      kind: "title",
      header: "Workflow",
      sortable: true,
      hideable: false,
      cell: (row) => <span className="block truncate font-medium select-text">{row.name}</span>,
    },
    {
      id: "system",
      kind: "status",
      header: <span className="sr-only">System</span>,
      label: "System",
      // An empty fragment leaves this indicator blank instead of invoking the table’s missing-value dash.
      cell: (row) => (row.system ? <Badge variant="outline">System</Badge> : <></>),
    },
    {
      id: "triggers",
      kind: "text",
      header: "Starts when",
      cell: (row) => <TextCell>{row.triggers.join(" · ")}</TextCell>,
    },
    {
      id: "status",
      kind: "status",
      header: "Status",
      sortable: true,
      cell: (row) => <StatusCell row={row} />,
    },
    {
      id: "lastRun",
      kind: "status",
      header: "Last run",
      sortable: true,
      cell: (row) => <LastRunCell now={now} row={row} />,
    },
    {
      id: "nextRun",
      kind: "date",
      header: "Next run",
      sortable: true,
      cell: (row) => (
        <TextCell>
          {row.nextRunAt ? nextRunWords(row.nextRunAt, now).replace(/^Next: /, "") : null}
        </TextCell>
      ),
    },
    {
      id: "failures",
      kind: "count",
      header: "Failures (7 days)",
      label: "Failures in the last 7 days",
      sortable: true,
      cell: (row) => <CountCell>{String(row.failures)}</CountCell>,
    },
  ];
}

/** What waits for a yes before it happens: archiving (it cannot be undone from the list). */
interface PendingArchive {
  readonly ids: readonly string[];
  readonly name?: string;
}

/** A pause that stops a system check's work, after its warning (spec 10.3). */
interface PendingPause {
  readonly ids: readonly string[];
  readonly title: string;
  readonly warnings: readonly string[];
  /** One row from its menu, or the selection from the bulk menu. */
  readonly bulk: boolean;
}

/**
 * The workspace's workflows, synced: search, filter and sort run locally, j/k move, Enter opens
 * the editor, x selects, and selected rows pause, resume or archive together. Hovering or
 * focusing a row warms the editor's chunk and data.
 */
export function WorkflowsTable({ userId, workspaceId }: { userId: string; workspaceId: string }) {
  const router = useRouter();
  const stack = useRecordStack();
  const [createKind] = useCreateSheet();
  const runsList = useRecordRuns();
  const [position, setPosition] = useState<ListPosition>(noPosition);
  const [keyed, setKeyed] = useState(false);
  const [archiving, setArchiving] = useState<PendingArchive | null>(null);
  const [pausing, setPausing] = useState<PendingPause | null>(null);
  // Owners and admins change system workflows; members see them (spec 10.5).
  const role = useWorkspaceMembers(workspaceId).find((member) => member.userId === userId)?.role;
  const manager = isManager(role);
  const frame = useRef<HTMLDivElement>(null);

  const workflows = useLiveQuery({
    query: (q) => q.from({ workflow: workflowsCollection(workspaceId) }),
  });

  const triggers = useLiveQuery({
    query: (q) => q.from({ trigger: workflowTriggersCollection(workspaceId) }),
  });

  const runs = useLiveQuery({
    query: (q) => q.from({ run: workflowRunsCollection(workspaceId) }),
  });

  const now = useMinuteClock();

  const all = workflowListRows({
    workflows: workflows.data ?? [],
    triggers: triggers.data ?? [],
    runs: runs.data ?? [],
    now,
  });

  const rows = listedRows(all);

  const list = useListTable<WorkflowListRow, never, Facet, Column>({
    tableId: "workflows",
    searchParams: SEARCH_PARAMS,
    rows,
    loading: workflows.isLoading,
    getRowId: (row) => row.id,
    haystack: (row) => `${row.name} ${row.description} ${row.triggers.join(" ")}`,
    sortValues: {
      name: (row) => row.name.toLowerCase(),
      status: statusRank,
      lastRun: (row) => row.lastRun?.at ?? "",
      nextRun: (row) => row.nextRunAt ?? "",
      failures: (row) => row.failures,
    },
    facetOf: { status: (row) => row.status.key },
    tieBreak: (left, right) => right.createdAt.localeCompare(left.createdAt),
    noun: "workflows",
    searchPlaceholder: "Search workflows",
    // Every workspace has its system checks (ADR 0057): a loaded list with none is a workspace
    // whose checks the hub is still making. Loading rows show while the shape syncs.
    blank: {
      title: "Setting up your system checks",
      description: "Comp AI's checks appear here as soon as they are made.",
      busy: true,
    },
    filtered: "No matching workflows.",
  });

  const setStatus = useMutation({
    ...setWorkflowStatusMutation,
    onError: (error) => toast.error(error.message),
  });

  const bulk = useMutation({
    ...bulkWorkflowsMutation,
    onSuccess: (result, { action }) => {
      const message = bulkMessage(action, result);

      if (message.ok) toast.success(message.text);
      else toast.error(message.text);
    },
    onError: (error) => toast.error(error.message),
  });

  const open = (fromKeys: boolean) => (id: string) => {
    setPosition({ activeId: id, anchorId: null });
    setKeyed(fromKeys);
    void router.navigate({ href: workflowHref(id) });
  };

  const moveTo = (next: ListPosition) => {
    setPosition(next);
    setKeyed(true);
    list.reveal(next.activeId);
  };

  const ids = list.visible.map((row) => row.id);

  useListKeys({
    ids,
    position,
    setPosition: moveTo,
    selection: list.selection,
    enabled:
      stack.entries.length === 0 &&
      createKind === null &&
      archiving === null &&
      pausing === null &&
      runsList.target === null,
    onOpen: open(true),
    onFilter: () => frame.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus(),
  });

  const act = (row: WorkflowListRow, action: WorkflowStatusAction) =>
    setStatus.mutate({ userId, workspaceId, id: row.id, action });

  const selected = rows.filter((row) => list.selection.ids.includes(row.id));
  const offered = bulkActions(selected, manager);
  const count = list.selection.count;
  const noun = count === 1 ? "workflow" : "workflows";

  const runBulk = (action: WorkflowStatusAction, chosen: readonly string[]) =>
    bulk.mutate({ workspaceId, action, ids: chosen }, { onSuccess: () => list.selection.clear() });

  // Pausing a check stops its evidence, tasks or claims: its warning asks first.
  const pause = (chosen: readonly WorkflowListRow[], fromBulk: boolean) => {
    const pausable = actionIds(chosen, "pause", manager);
    const warn = pauseConfirm(chosen, manager, checkPauseWarning);

    if (warn) return setPausing({ ids: pausable, ...warn, bulk: fromBulk });

    if (fromBulk) return runBulk("pause", pausable);

    const [row] = chosen;

    if (row) act(row, "pause");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4" ref={frame}>
      <DataTable
        {...list.tableProps}
        activeRowId={keyed ? position.activeId : null}
        columns={workflowColumns(now)}
        facets={[STATUS_FACET]}
        onRowClick={(row) => open(false)(row.id)}
        onRowHover={(row) => {
          // Pointer or focus on a row: warm the canvas chunk and the editor route's data. `href`
          // wins over `to` when the router builds the location; `to` only satisfies the type.
          preloadWorkflowCanvas();
          void router
            .preloadRoute({ to: "/workflows", href: workflowHref(row.id) })
            .catch(() => {});
        }}
        rowActions={workflowRowMenu({
          manager,
          open: open(false),
          act,
          pause: (row) => pause([row], false),
          archive: (row) => setArchiving({ ids: [row.id], name: row.name }),
        })}
        selection={{
          state: list.selection,
          rowLabel: (row) => row.name,
          actions: (
            <BulkActionsMenu pending={bulk.isPending}>
              <DropdownMenuItem disabled={!offered.pause} onClick={() => pause(selected, true)}>
                {`Pause ${count} ${noun}`}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!offered.resume}
                onClick={() => runBulk("resume", actionIds(selected, "resume", manager))}
              >
                {`Resume ${count} ${noun}`}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!offered.archive}
                onClick={() => {
                  // Checks are never archived; the rest of the selection is.
                  const chosen = actionIds(selected, "archive", manager);

                  const only =
                    chosen.length === 1 ? selected.find((row) => row.id === chosen[0]) : undefined;

                  setArchiving(only ? { ids: chosen, name: only.name } : { ids: chosen });
                }}
              >
                {`Archive ${count} ${noun}`}
              </DropdownMenuItem>
            </BulkActionsMenu>
          ),
        }}
      />
      <ConfirmDialog
        confirmLabel={
          archiving && archiving.ids.length > 1
            ? `Archive ${archiving.ids.length} workflows`
            : "Archive workflow"
        }
        description="It stops running and leaves this list. Its runs and versions are kept."
        onConfirm={() => {
          if (!archiving) return;

          // The bulk route takes one id as well; its toast names what changed and what did not.
          bulk.mutate(
            { workspaceId, action: "archive", ids: archiving.ids },
            {
              onSuccess: () => {
                list.selection.clear();
                setArchiving(null);
              },
            },
          );
        }}
        onOpenChange={(next) => {
          if (!next) setArchiving(null);
        }}
        open={archiving !== null}
        pending={bulk.isPending}
        title={
          archiving?.name ? `Archive ${archiving.name}?` : archiveTitle(archiving?.ids.length ?? 0)
        }
      />
      <ConfirmDialog
        confirmLabel={
          pausing && pausing.ids.length > 1 ? `Pause ${pausing.ids.length} workflows` : "Pause"
        }
        description={
          pausing && pausing.warnings.length > 1
            ? "Each one stops for this workspace until you resume it."
            : (pausing?.warnings[0] ?? "")
        }
        onConfirm={() => {
          if (!pausing) return;

          if (pausing.bulk)
            return bulk.mutate(
              { workspaceId, action: "pause", ids: pausing.ids },
              {
                onSuccess: () => {
                  list.selection.clear();
                  setPausing(null);
                },
              },
            );

          const [id] = pausing.ids;

          if (id)
            setStatus.mutate(
              { userId, workspaceId, id, action: "pause" },
              { onSuccess: () => setPausing(null) },
            );
        }}
        onOpenChange={(next) => {
          if (!next) setPausing(null);
        }}
        open={pausing !== null}
        pending={bulk.isPending || setStatus.isPending}
        title={pausing?.title ?? "Pause?"}
      >
        {pausing && pausing.warnings.length > 1 ? (
          <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
            {pausing.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}

interface RowMenuActions {
  /** The viewer is an owner or admin, who change system workflows. */
  readonly manager: boolean;
  readonly open: (id: string) => void;
  readonly act: (row: WorkflowListRow, action: WorkflowStatusAction) => void;
  /** Pause asks first for a check. */
  readonly pause: (row: WorkflowListRow) => void;
  readonly archive: (row: WorkflowListRow) => void;
}

/**
 * Each row's `…` menu: open, then pause or resume, and archive, by the row's status and the
 * viewer's role. A check never archives.
 */
function workflowRowMenu({ manager, open, act, pause, archive }: RowMenuActions) {
  return function WorkflowRowMenu(row: WorkflowListRow) {
    const can = rowActions(row, manager);

    return (
      <RecordRowMenu
        items={[
          { id: "open", label: "Open", onSelect: () => open(row.id) },
          ...(can.pause
            ? [{ id: "pause", label: row.check ? "Pause…" : "Pause", onSelect: () => pause(row) }]
            : []),
          ...(can.resume
            ? [{ id: "resume", label: "Resume", onSelect: () => act(row, "resume") }]
            : []),
          ...(can.archive
            ? [{ id: "archive", label: "Archive", separate: true, onSelect: () => archive(row) }]
            : []),
        ]}
        label={`Actions for ${row.name}`}
      />
    );
  };
}
