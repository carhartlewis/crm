import type { DataTableColumn } from "@comp/ui/patterns/data-table/data-table";
import { BulkOptionMenu } from "@comp/ui/patterns/data-table/bulk-actions";
import { createListSearchParams } from "@comp/ui/patterns/data-table/list-search-params";
import { TextCell, TitleCell } from "@comp/ui/patterns/data-table/table-cells";
import { EmptyCellDash } from "@comp/ui/patterns/empty-cell";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { frameworksByControl } from "../../lib/compliance/derive.ts";
import {
  labelOf,
  optionsOf,
  TASK_PRIORITY_LABELS,
  TASK_SOURCES,
  TASK_STATUS_LABELS,
  taskSourceLabel,
} from "../../lib/compliance/labels.ts";
import type { Control, Framework, Task } from "../../lib/compliance/rows.ts";
import {
  isHubTask,
  isKindTask,
  isMyOpenTask,
  isOpenTask,
  listedTasks,
  taskItems,
  tasksCollection,
} from "../../lib/compliance/tasks.ts";
import {
  type Member,
  byId,
  useControls,
  useFrameworks,
  useMembers,
  useRequirementControls,
  useRequirements,
  useTasks,
} from "../compliance/use-compliance.ts";
import { ControlLink, DueDate, MemberCell, Word } from "../compliance/visuals.tsx";
import { onlySigninOf } from "../../lib/signin-tasks.ts";
import { useOpenSignin } from "../browser-signins/open-signin.ts";
import { memberFacet, RecordTable } from "../records/record-table.tsx";

type Facet = "status" | "assignee" | "source" | "framework" | "priority";

const SEARCH_PARAMS = createListSearchParams<"view", Facet>({
  defaultSort: "due",
  defaultDir: "asc",
  tabId: "view",
  facetIds: ["status", "assignee", "source", "framework", "priority"],
});

type Column =
  | "title"
  | "status"
  | "assignee"
  | "due"
  | "source"
  | "control"
  | "frameworks"
  | "priority";

/** Due-date choices for the row menu and the bulk menu. */
const DUE_CHOICES = [
  { value: "today", label: "Today", days: 0 },
  { value: "tomorrow", label: "Tomorrow", days: 1 },
  { value: "week", label: "In a week", days: 7 },
  { value: "two-weeks", label: "In two weeks", days: 14 },
  { value: "none", label: "No due date", days: null },
] as const;

/** The end of the day `days` from now, as an ISO time; null clears the date. */
function dueIn(days: number | null) {
  if (days === null) return null;

  const at = new Date();

  at.setDate(at.getDate() + days);
  at.setHours(23, 59, 0, 0);

  return at.toISOString();
}

const PRIORITY_ORDER = ["urgent", "high", "normal", "low"];

/** The list's columns; their cells read the joins built in render. */
function taskColumns({
  memberOf,
  controlsById,
  taskFrameworks,
}: {
  readonly memberOf: (id: string | null) => Member | null;
  readonly controlsById: ReadonlyMap<string, Control>;
  readonly taskFrameworks: (task: Task) => readonly Framework[];
}): DataTableColumn<Task, Column>[] {
  return [
    {
      id: "title",
      kind: "title",
      header: "Title",
      sortable: true,
      hideable: false,
      // A hub task shows how many records it still covers.
      cell: (row) => (
        <TitleCell count={isKindTask(row) && isOpenTask(row) ? taskItems(row).length : undefined}>
          {row.title}
        </TitleCell>
      ),
    },
    {
      id: "status",
      kind: "status",
      header: "Status",
      sortable: true,
      cell: (row) => (
        <Word muted={!isOpenTask(row)}>
          {row.archived_at ? "Archived" : labelOf(TASK_STATUS_LABELS, row.status)}
        </Word>
      ),
    },
    {
      id: "assignee",
      kind: "person",
      header: "Assignee",
      sortable: true,
      cell: (row) => <MemberCell member={memberOf(row.assignee_user_id)} />,
    },
    {
      id: "due",
      kind: "date",
      header: "Due",
      sortable: true,
      cell: (row) => <DueDate done={!isOpenTask(row)} value={row.due_at} />,
    },
    {
      id: "source",
      kind: "text",
      header: "Source",
      sortable: true,
      cell: (row) => <TextCell>{taskSourceLabel(row.producer, row.subject_ref)}</TextCell>,
    },
    {
      id: "control",
      kind: "short",
      header: "Control",
      sortable: true,
      cell: (row) => {
        const control = row.control_id ? controlsById.get(row.control_id) : undefined;

        return control ? <ControlLink id={control.id} scfId={control.scf_id} /> : <EmptyCellDash />;
      },
    },
    {
      id: "frameworks",
      kind: "text",
      header: "Frameworks",
      cell: (row) => (
        <TextCell>
          {taskFrameworks(row)
            .map((framework) => framework.name)
            .join(", ") || null}
        </TextCell>
      ),
    },
    {
      id: "priority",
      kind: "status",
      header: "Priority",
      sortable: true,
      cell: (row) => <Word>{labelOf(TASK_PRIORITY_LABELS, row.priority)}</Word>,
    },
  ];
}

/** Tasks, synced locally: search, filter and sort never wait on the network. */
export function TasksTable({ userId, workspaceId }: { userId: string; workspaceId: string }) {
  const collection = tasksCollection(workspaceId);
  const { rows: all, loading } = useTasks(workspaceId);
  // Member tasks and one hub task per kind of work (ADR 0059).
  const tasks = listedTasks(all);
  const { rows: controls } = useControls(workspaceId);
  const { rows: frameworks } = useFrameworks(workspaceId);
  const { rows: requirements } = useRequirements(workspaceId);
  const { rows: links } = useRequirementControls(workspaceId);
  const { members, memberOf, nameOf } = useMembers(workspaceId);

  const controlsById = byId(controls);
  const frameworksOf = frameworksByControl(frameworks, requirements, links);

  // A hub task's frameworks are its records' frameworks.
  const taskFrameworks = (task: Task): readonly Framework[] => {
    const controlIds = isKindTask(task)
      ? taskItems(task).flatMap((item) => (item.control_id ? [item.control_id] : []))
      : task.control_id
        ? [task.control_id]
        : [];

    return [
      ...new Map(
        controlIds
          .flatMap((id) => frameworksOf.get(id) ?? [])
          .map((framework) => [framework.id, framework]),
      ).values(),
    ];
  };

  // Edits change every chosen row at once; a refusal rolls them all back.
  const update = useMutation({
    mutationFn: async ({ ids, patch }: { ids: readonly string[]; patch: Partial<Task> }) => {
      if (ids.length === 0) return;

      await collection
        .update([...ids], (drafts) => {
          for (const draft of drafts) Object.assign(draft, patch);
        })
        .when("settled");
    },
    onError: (error) => toast.error(error.message),
  });

  const memberTasks = (ids: readonly string[]) =>
    ids.filter((id) => {
      const task = tasks.find((row) => row.id === id);

      return task !== undefined && !isHubTask(task);
    });

  // A hub task takes its due date and priority from its records.
  const ungrouped = (ids: readonly string[]) =>
    ids.filter((id) => {
      const task = tasks.find((row) => row.id === id);

      return task !== undefined && !isKindTask(task);
    });

  // A task that only asks for one sign-in opens its chat, as the native notice does.
  const openSignin = useOpenSignin(userId, workspaceId);

  const openRow = (id: string) => {
    const task = tasks.find((row) => row.id === id);
    const signinId = task ? onlySigninOf(task) : null;

    return signinId !== null && openSignin(signinId);
  };

  const columns = taskColumns({
    memberOf,
    controlsById,
    taskFrameworks,
  });

  return (
    <RecordTable
      openRow={openRow}
      blank={{ title: "No tasks yet", description: "Press ⌥⇧T to add one." }}
      bulkActions={(ids) => {
        const own = memberTasks(ids);

        return own.length > 0
          ? [
              {
                id: "complete",
                label: `Complete ${own.length} ${own.length === 1 ? "task" : "tasks"}`,
                run: () => update.mutate({ ids: own, patch: { status: "done" } }),
              },
            ]
          : [];
      }}
      columns={columns}
      facetOf={{
        status: (row) => (row.archived_at ? "archived" : row.status),
        assignee: (row) => row.assignee_user_id ?? "none",
        source: (row) => taskSourceLabel(row.producer, row.subject_ref),
        framework: (row) => taskFrameworks(row).map((framework) => framework.id),
        priority: (row) => row.priority,
      }}
      facets={[
        {
          id: "status",
          label: "Status",
          options: [...optionsOf(TASK_STATUS_LABELS), { value: "archived", label: "Archived" }],
        },
        memberFacet("assignee", "Assignee", members),
        {
          id: "source",
          label: "Source",
          options: TASK_SOURCES.map((source) => ({ value: source, label: source })),
        },
        {
          id: "framework",
          label: "Framework",
          options: frameworks
            .filter((framework) => framework.status === "active")
            .map((framework) => ({ value: framework.id, label: framework.name })),
        },
        { id: "priority", label: "Priority", options: optionsOf(TASK_PRIORITY_LABELS) },
      ]}
      haystack={(row) =>
        [row.title, row.description ?? "", ...taskItems(row).map((item) => item.title)].join(" ")
      }
      kind="task"
      label={(row) => row.title}
      loading={loading}
      noun={{ one: "task", many: "tasks" }}
      pending={update.isPending}
      renderBulkActions={(ids, clear) => (
        <>
          <BulkOptionMenu
            label="Assign"
            onSelect={(value) => {
              update.mutate({ ids, patch: { assignee_user_id: value === "none" ? null : value } });
              clear();
            }}
            options={[
              ...members.map((member) => ({ value: member.id, label: member.name })),
              { value: "none", label: "Unassigned" },
            ]}
          />
          <BulkOptionMenu
            label="Set due date"
            onSelect={(value) => {
              const choice = DUE_CHOICES.find((entry) => entry.value === value);

              if (choice) {
                update.mutate({ ids: ungrouped(ids), patch: { due_at: dueIn(choice.days) } });
              }

              clear();
            }}
            options={DUE_CHOICES}
          />
        </>
      )}
      rowMenu={(row) => [
        ...members.map((member) => ({
          id: `assign:${member.id}`,
          label: `Assign to ${member.name}`,
          onSelect: () => update.mutate({ ids: [row.id], patch: { assignee_user_id: member.id } }),
        })),
        ...(isKindTask(row)
          ? []
          : DUE_CHOICES.map((choice) => ({
              id: `due:${choice.value}`,
              label: choice.days === null ? "Clear due date" : `Due ${choice.label.toLowerCase()}`,
              onSelect: () =>
                update.mutate({ ids: [row.id], patch: { due_at: dueIn(choice.days) } }),
            }))),
        // Hub tasks close with their source (spec 4.4).
        ...(isHubTask(row)
          ? []
          : [
              ...(isOpenTask(row)
                ? [
                    {
                      id: "complete",
                      label: "Complete",
                      onSelect: () => update.mutate({ ids: [row.id], patch: { status: "done" } }),
                    },
                  ]
                : []),
              row.archived_at
                ? {
                    id: "restore",
                    label: "Restore",
                    onSelect: () => update.mutate({ ids: [row.id], patch: { archived_at: null } }),
                  }
                : {
                    id: "archive",
                    label: "Archive",
                    onSelect: () =>
                      update.mutate({
                        ids: [row.id],
                        patch: { archived_at: new Date().toISOString() },
                      }),
                  },
            ]),
      ]}
      rows={tasks}
      searchParams={SEARCH_PARAMS}
      searchPlaceholder="Search tasks…"
      sortValues={{
        title: (row) => row.title.toLowerCase(),
        status: (row) => row.status,
        assignee: (row) => nameOf(row.assignee_user_id) ?? "",
        due: (row) => row.due_at ?? "9999",
        source: (row) => taskSourceLabel(row.producer, row.subject_ref),
        control: (row) => (row.control_id ? (controlsById.get(row.control_id)?.scf_id ?? "") : ""),
        priority: (row) => String(PRIORITY_ORDER.indexOf(row.priority)),
      }}
      tableId="tasks"
      views={{
        label: "View",
        allLabel: "My open tasks",
        items: [
          {
            value: "all",
            label: "My open tasks",
            test: (row) => isMyOpenTask(row, userId),
          },
          { value: "open", label: "All open", test: isOpenTask },
          { value: "done", label: "Done", test: (row) => row.status === "done" },
        ],
      }}
    />
  );
}
