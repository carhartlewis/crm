import { TASK_FIELDS } from "@comp/core/records";
import { TASK_PRIORITIES, TASK_STATUSES } from "@comp/core/compliance";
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
import { isHubTask, isOpenTask, tasksCollection } from "../../lib/compliance/tasks.ts";
import { type RecordKind, useOpenRecord, useRecordSheet } from "../../lib/records.ts";
import { runLabel, signalRecord, signalSource } from "../../lib/compliance/pentest-rules.ts";
import { taskDeviceId } from "../../lib/compliance/device-rules.ts";
import { DayDetail, MemberDetail, shortDate, useSave } from "../compliance/sheet-parts.tsx";
import {
  byId,
  useControls,
  useDevices,
  useEvidence,
  useMembers,
  usePentestFindings,
  usePentestRuns,
  usePolicies,
  useRisks,
  useTaskLinks,
  useTasks,
} from "../compliance/use-compliance.ts";
import { LinkedTitle, MemberAvatar, RecordLink, RecordMarkView } from "../compliance/visuals.tsx";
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
 * source, so it has no Complete or Archive; Assign and the due date stay (spec 4.4).
 */
export default function TaskSheet({ workspaceId }: { userId: string; workspaceId: string }) {
  const record = useRecordSheet("task");
  const { rows: tasks, loading } = useTasks(workspaceId);
  const { members, memberOf } = useMembers(workspaceId);
  const linksOf = useTaskLinks(workspaceId);
  const openRecord = useOpenRecord();
  const current = tasks.find((row) => row.id === record.id);
  const { set } = useSave<Task>(tasksCollection(workspaceId), current?.id ?? null);
  const hub = current ? isHubTask(current) : false;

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
                    <DayDetail
                      label="Due"
                      onSave={(value) => set({ due_at: value })}
                      value={current.due_at}
                    />
                  </DetailRow>
                  <DetailRow label="Priority">
                    <ChoiceDetail
                      label="Priority"
                      onSave={(value) => value && set({ priority: value })}
                      options={TASK_PRIORITIES.map((value) => ({
                        value,
                        label: labelOf(TASK_PRIORITY_LABELS, value),
                      }))}
                      value={current.priority}
                    />
                  </DetailRow>
                </DetailList>
              </EntitySection>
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
              <TaskLinks task={current} workspaceId={workspaceId} />
            </>
          ) : null,
        },
      ]}
    />
  );
}

/** The records a task is about: its control, evidence item, risk, source record and device. */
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
  const source = signalRecord(signalSource(task.subject_ref));

  const control = task.control_id ? controls.get(task.control_id) : undefined;
  const item = task.evidence_id ? evidence.get(task.evidence_id) : undefined;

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
