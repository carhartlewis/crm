import { TASK_FIELDS } from "@comp/core/records";
import { TASK_PRIORITIES, TASK_STATUSES } from "@comp/core/compliance";
import type { EntityTableColumn } from "@comp/ui/patterns/entity-sheet";
import { RecordChip } from "@comp/ui/patterns/record-list";
import type { ReactNode } from "react";
import { EntityHeader, EntitySection, EntitySheet } from "@comp/ui/patterns/entity-sheet";

import {
  labelOf,
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
  taskSourceLabel,
} from "../../lib/compliance/labels.ts";
import type { Task } from "../../lib/compliance/rows.ts";
import type { TaskItem } from "@comp/compliance/tasks";
import { signinIdOfRef } from "../../lib/signin-tasks.ts";
import { useOpenSignin } from "../browser-signins/open-signin.ts";
import {
  isHubTask,
  isKindTask,
  isOpenTask,
  taskItems,
  tasksCollection,
} from "../../lib/compliance/tasks.ts";
import { type RecordKind, useOpenRecord, useRecordSheet } from "../../lib/records.ts";
import { runLabel, signalRecord, signalSource } from "../../lib/compliance/pentest-rules.ts";
import { taskDeviceId } from "../../lib/compliance/device-rules.ts";
import {
  counted,
  DayDetail,
  MemberDetail,
  SheetList,
  shortDate,
  useSave,
} from "../compliance/sheet-parts.tsx";
import {
  byId,
  useControls,
  useDevices,
  useEvidence,
  useFrameworks,
  useMembers,
  usePentestFindings,
  usePentestRuns,
  usePolicies,
  useRequirements,
  useRisks,
  useTaskLinks,
  useTasks,
  type Member,
} from "../compliance/use-compliance.ts";
import {
  DueDate,
  LinkedTitle,
  MemberAvatar,
  MemberCell,
  RecordLink,
  RecordMarkView,
} from "../compliance/visuals.tsx";
import {
  ChoiceDetail,
  DetailList,
  DetailRow,
  ProseDetail,
  StaticDetail,
  TextDetail,
} from "../records/detail-fields.tsx";

/**
 * A task's sheet (`?sheet=task:<id>`), mounted once in the shell. A hub task closes with its
 * source, so it has no Complete or Archive; Assign and the due date stay (spec 4.4). A hub task
 * is one per kind of work (ADR 0059): it lists the open records it covers, each of which opens
 * its record's sheet, and its due date and priority come from them.
 */
export default function TaskSheet({
  userId,
  workspaceId,
}: {
  userId: string;
  workspaceId: string;
}) {
  const record = useRecordSheet("task");
  const { rows: tasks, loading } = useTasks(workspaceId);
  const { members, memberOf } = useMembers(workspaceId);
  const linksOf = useTaskLinks(workspaceId);
  const openRecord = useOpenRecord();
  const current = tasks.find((row) => row.id === record.id);
  const { set } = useSave<Task>(tasksCollection(workspaceId), current?.id ?? null);
  const hub = current ? isHubTask(current) : false;
  const grouped = current ? isKindTask(current) : false;
  const items = current && isOpenTask(current) ? taskItems(current) : [];
  const openItemRecord = useOpenItemRecord(userId, workspaceId);

  const menu =
    current && !hub
      ? [
          ...(isOpenTask(current)
            ? [{ id: "complete", label: "Complete", onSelect: () => set({ status: "done" }) }]
            : [{ id: "reopen", label: "Reopen", onSelect: () => set({ status: "open" }) }]),
          current.archived_at
            ? { id: "restore", label: "Restore", onSelect: () => set({ archived_at: null }) }
            : {
                id: "archive",
                label: "Archive",
                onSelect: () => set({ archived_at: new Date().toISOString() }),
              },
        ]
      : [];

  const assignee = memberOf(current?.assignee_user_id);

  // The person or vendor a hub task is about shows as its chip in the title, which opens it.
  const title = current ? (
    <LinkedTitle
      links={linksOf(current)}
      onOpen={(link) => void openRecord(link.kind, link.id)}
      title={current.title}
    />
  ) : null;

  return (
    <EntitySheet
      header={
        current ? (
          <EntityHeader
            menu={menu}
            status={
              current.archived_at
                ? "Archived"
                : taskSourceLabel(current.producer, current.subject_ref)
            }
            heading={title}
            title={current.title}
          />
        ) : null
      }
      label="Task"
      loading={record.isOpen && !current && loading}
      onClose={() => void record.close()}
      onTabChange={(tab) => void record.setTab(tab)}
      open={record.isOpen}
      facts={
        current
          ? [
              {
                kind: "status",
                label: "Status",
                value: labelOf(TASK_STATUS_LABELS, current.status),
              },
              {
                kind: "person",
                label: "Assignee",
                value: assignee ? (
                  <>
                    <MemberAvatar member={assignee} />
                    <span className="truncate">{assignee.name}</span>
                  </>
                ) : (
                  "Unassigned"
                ),
              },
              { kind: "due", label: "Due", value: shortDate(current.due_at) ?? "—" },
              {
                kind: "status",
                label: "Priority",
                value: labelOf(TASK_PRIORITY_LABELS, current.priority),
              },
            ]
          : []
      }
      tab={record.tab}
      tabs={[
        {
          id: "overview",
          label: "Overview",
          content: current ? (
            <>
              {grouped ? (
                <SheetList
                  columns={itemColumns({ memberOf, linksOf })}
                  empty="Nothing left to do."
                  getRowId={(row) => row.ref}
                  label="Records"
                  onRowClick={openItemRecord}
                  rows={items}
                  summary={counted(items.length, "open record")}
                />
              ) : null}
              {hub && current.closes_when ? (
                <EntitySection label="Closes when">
                  <p className="text-pretty text-muted-foreground leading-5">
                    {current.closes_when}
                  </p>
                </EntitySection>
              ) : null}
              <EntitySection label="Details">
                <DetailList columns={2}>
                  <DetailRow label="Title">
                    {hub ? (
                      <StaticDetail>{title}</StaticDetail>
                    ) : (
                      <TextDetail
                        onSave={(value) => value && set({ title: value })}
                        spec={TASK_FIELDS.title}
                        value={current.title}
                      />
                    )}
                  </DetailRow>
                  <DetailRow label="Status">
                    <ChoiceDetail
                      label="Status"
                      onSave={(value) => value && set({ status: value })}
                      options={TASK_STATUSES.filter(
                        // A hub task's status moves between open and in progress only.
                        (status) => !hub || status === "open" || status === "in_progress",
                      ).map((value) => ({ value, label: labelOf(TASK_STATUS_LABELS, value) }))}
                      value={current.status}
                    />
                  </DetailRow>
                  <DetailRow label="Assignee">
                    <MemberDetail
                      label="Assignee"
                      members={members}
                      none="Unassigned"
                      onSave={(value) => set({ assignee_user_id: value })}
                      value={current.assignee_user_id}
                    />
                  </DetailRow>
                  <DetailRow label="Due">
                    {grouped ? (
                      <StaticDetail>{shortDate(current.due_at) ?? "—"}</StaticDetail>
                    ) : (
                      <DayDetail
                        label="Due"
                        onSave={(value) => set({ due_at: value })}
                        value={current.due_at}
                      />
                    )}
                  </DetailRow>
                  <DetailRow label="Priority">
                    {grouped ? (
                      <StaticDetail>{labelOf(TASK_PRIORITY_LABELS, current.priority)}</StaticDetail>
                    ) : (
                      <ChoiceDetail
                        label="Priority"
                        onSave={(value) => value && set({ priority: value })}
                        options={TASK_PRIORITIES.map((value) => ({
                          value,
                          label: labelOf(TASK_PRIORITY_LABELS, value),
                        }))}
                        value={current.priority}
                      />
                    )}
                  </DetailRow>
                </DetailList>
              </EntitySection>
              {grouped && !current.description ? null : (
                <EntitySection label="Description">
                  {hub ? (
                    <p className="whitespace-pre-wrap text-pretty text-muted-foreground leading-5">
                      {current.description ?? "No description."}
                    </p>
                  ) : (
                    <ProseDetail
                      onSave={(value) => set({ description: value })}
                      placeholder="Add a description…"
                      spec={TASK_FIELDS.description}
                      value={current.description}
                    />
                  )}
                </EntitySection>
              )}
              <TaskLinks task={current} workspaceId={workspaceId} />
            </>
          ) : null,
        },
      ]}
    />
  );
}

/**
 * The records a task is about: its control, evidence item, framework or requirement (ADR 0067),
 * risk, source record and device. A requirement opens its framework's Requirements tab.
 */
function TaskLinks({ task, workspaceId }: { task: Task; workspaceId: string }) {
  const openRecord = useOpenRecord();
  const controls = byId(useControls(workspaceId).rows);
  const evidence = byId(useEvidence(workspaceId).rows);
  const risks = byId(useRisks(workspaceId).rows);
  const linksOf = useTaskLinks(workspaceId);
  const policies = byId(usePolicies(workspaceId).rows);
  const pentestRuns = byId(usePentestRuns(workspaceId).rows);
  const pentestFindings = byId(usePentestFindings(workspaceId).rows);
  const devices = byId(useDevices(workspaceId).rows);
  const frameworks = byId(useFrameworks(workspaceId).rows);
  const requirements = byId(useRequirements(workspaceId).rows);
  const source = signalRecord(signalSource(task.subject_ref));

  const control = task.control_id ? controls.get(task.control_id) : undefined;
  const item = task.evidence_id ? evidence.get(task.evidence_id) : undefined;
  const requirement = task.requirement_id ? requirements.get(task.requirement_id) : undefined;

  const named = (
    label: string,
    kind: RecordKind,
    id: string | null,
    name: (id: string) => string | undefined,
  ) => {
    const found = id ? name(id) : undefined;

    return id && found ? [{ label, name: found, open: () => void openRecord(kind, id) }] : [];
  };

  // The person and vendor show as their chips, with their avatar or logo.
  const chips = linksOf(task).map((link) => ({
    label: link.kind === "person" ? "Person" : "Vendor",
    name: link.name,
    mark: <RecordMarkView mark={link.mark} size="xs" />,
    open: () => void openRecord(link.kind, link.id),
  }));

  const links: readonly { label: string; name: string; mark?: ReactNode; open?: () => void }[] = [
    ...(control
      ? [
          {
            label: "Control",
            name: `${control.scf_id} ${control.name}`,
            open: () => void openRecord("control", control.id),
          },
        ]
      : []),
    ...(item ? [{ label: "Evidence", name: `${item.code} ${item.name}` }] : []),
    ...named("Framework", "framework", task.framework_id, (id) => frameworks.get(id)?.name),
    ...(requirement
      ? [
          {
            label: "Requirement",
            name: `${requirement.code}${requirement.name ? ` ${requirement.name}` : ""}`,
            open: () => void openRecord("framework", requirement.framework_id, "requirements"),
          },
        ]
      : []),
    ...named("Risk", "risk", task.risk_id, (id) => risks.get(id)?.title),
    ...chips,
    ...named("Policy", "policy", task.policy_id, (id) => policies.get(id)?.name),
    ...(source?.kind === "pentest"
      ? named("Pentest", "pentest", source.id, (id) => {
          const run = pentestRuns.get(id);

          return run ? runLabel(run) : undefined;
        })
      : []),
    ...(source?.kind === "pentest_finding"
      ? named("Finding", "pentest_finding", source.id, (id) => pentestFindings.get(id)?.title)
      : []),
    ...named("Device", "device", taskDeviceId(task.subject_ref), (id) => devices.get(id)?.name),
  ];

  if (links.length === 0) return null;

  return (
    <EntitySection label="Links">
      <DetailList columns={2}>
        {links.map((entry) => (
          <DetailRow key={entry.label} label={entry.label}>
            <span className="flex min-w-0 px-2 py-1">
              {entry.mark && entry.open ? (
                <RecordChip icon={entry.mark} label={entry.name} onOpen={entry.open} />
              ) : entry.open ? (
                <RecordLink onOpen={entry.open}>{entry.name}</RecordLink>
              ) : (
                <span className="truncate select-text">{entry.name}</span>
              )}
            </span>
          </DetailRow>
        ))}
      </DetailList>
    </EntitySection>
  );
}

/**
 * Opens the record a hub task's item is about: its person, vendor, policy, device, pentest
 * record, risk or control, the first it names.
 */
function useOpenItemRecord(userId: string, workspaceId: string) {
  const openRecord = useOpenRecord();
  const devices = byId(useDevices(workspaceId).rows);
  const openSignin = useOpenSignin(userId, workspaceId);

  return (item: TaskItem) => {
    // A sign-in's row opens its chat, where the person signs in again (ADR 0061).
    const signinId = signinIdOfRef(item.ref);

    if (signinId && openSignin(signinId)) return;

    const source = signalRecord(signalSource(item.ref));
    const deviceId = taskDeviceId(item.ref);

    if (item.person_id) return void openRecord("person", item.person_id);

    if (item.vendor_id) return void openRecord("vendor", item.vendor_id);

    if (item.policy_id) return void openRecord("policy", item.policy_id);

    if (deviceId && devices.has(deviceId)) return void openRecord("device", deviceId);

    if (source) return void openRecord(source.kind, source.id);

    if (item.risk_id) return void openRecord("risk", item.risk_id);

    if (item.control_id) void openRecord("control", item.control_id);
  };
}

/** A hub task's records: what each one is about, who has it and when it is due. */
function itemColumns({
  memberOf,
  linksOf,
}: {
  readonly memberOf: (id: string | null) => Member | null;
  readonly linksOf: ReturnType<typeof useTaskLinks>;
}): readonly EntityTableColumn<TaskItem>[] {
  return [
    {
      id: "title",
      header: "Record",
      width: "52%",
      cell: (row) => (
        <span className="truncate">
          <LinkedTitle links={linksOf(row)} title={row.title} />
        </span>
      ),
    },
    {
      id: "assignee",
      header: "Assignee",
      cell: (row) => <MemberCell member={memberOf(row.assignee_user_id)} />,
    },
    { id: "due", header: "Due", cell: (row) => <DueDate value={row.due_at} /> },
  ];
}
