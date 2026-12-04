import { PERSON_FIELDS } from "@comp/core/records";
import type { EntityTableColumn } from "@comp/ui/patterns/entity-sheet";
import {
  EMPLOYMENTS,
  PERSON_CHECK_KINDS,
  PERSON_CHECK_STATUSES,
  PERSON_STATUSES,
} from "@comp/core/compliance";
import { Field, FieldLabel } from "@comp/ui/components/field";
import { Input } from "@comp/ui/components/input";
import { ConfirmDialog } from "@comp/ui/patterns/confirm-dialog";
import {
  EntityAction,
  EntityHeader,
  EntitySection,
  EntitySheet,
  EntityStats,
} from "@comp/ui/patterns/entity-sheet";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { dayToIso } from "../../lib/compliance/fields.ts";
import {
  CHECK_KIND_LABELS,
  CHECK_STATUS_LABELS,
  EMPLOYMENT_LABELS,
  labelOf,
  PERSON_STATUS_LABELS,
  TASK_STATUS_LABELS,
} from "../../lib/compliance/labels.ts";
import {
  checkCount,
  isCountingCheck,
  peopleCollection,
  recordCheckMutation,
} from "../../lib/compliance/people.ts";
import { checkTally, deviceState, personDevices } from "../../lib/compliance/device-rules.ts";
import type { Device, Person, PersonCheck, Task } from "../../lib/compliance/rows.ts";
import { useOpenCreate } from "../../lib/create-sheet.ts";
import { useOpenRecord, useRecordSheet } from "../../lib/records.ts";
import { DateField } from "../date-field.tsx";
import { counted, DayDetail, SheetList, shortDate, useSave } from "../compliance/sheet-parts.tsx";
import {
  type Member,
  useDevices,
  useMembers,
  usePeople,
  usePersonChecks,
  useTasks,
} from "../compliance/use-compliance.ts";
import { CheckInTime, DeviceStateMark } from "../devices/device-visuals.tsx";
import { DESKTOP_DEVICE_HINT, DesktopDownloadLink } from "../devices/desktop-download.tsx";
import { DueDate, MemberCell, PersonMark, Word } from "../compliance/visuals.tsx";
import {
  ChoiceDetail,
  DetailList,
  DetailRow,
  SearchDetail,
  TextDetail,
} from "../records/detail-fields.tsx";
import { useMinuteClock } from "../../lib/minute-clock.ts";

/**
 * A person's sheet (`?sheet=person:<id>`), mounted once in the shell: their details, their
 * checks, their devices (spec 9.6) and their tasks (spec 4.5).
 */
export default function PersonSheet({
  userId,
  workspaceId,
}: {
  userId: string;
  workspaceId: string;
}) {
  const record = useRecordSheet("person");
  const { rows: people, loading } = usePeople(workspaceId);
  const { rows: checks } = usePersonChecks(workspaceId);
  const { rows: tasks } = useTasks(workspaceId);
  const { rows: devices } = useDevices(workspaceId);
  const { memberOf } = useMembers(workspaceId);
  const openRecord = useOpenRecord();
  const openCreate = useOpenCreate();
  const current = people.find((row) => row.id === record.id);
  const { set } = useSave<Person>(peopleCollection(workspaceId), current?.id ?? null);
  const [recording, setRecording] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const now = new Date(useMinuteClock());

  const mine = current ? checks.filter((check) => check.person_id === current.id) : [];

  const myTasks = current
    ? tasks.filter((task) => task.person_id === current.id && !task.archived_at)
    : [];

  const myDevices = current ? personDevices(devices, current.id) : [];
  const enrolled = myDevices.filter((device) => device.removed_at === null).length;
  const count = checkCount(mine, now);
  const active = current && current.status !== "leaving" && current.status !== "left";

  return (
    <>
      <EntitySheet
        header={
          current ? (
            <EntityHeader
              actions={
                <EntityAction onClick={() => setRecording(true)}>Record a check</EntityAction>
              }
              leading={<PersonMark memberOf={memberOf} person={current} size="lg" />}
              menu={
                active
                  ? [{ id: "leave", label: "Mark as left", onSelect: () => setLeaving(true) }]
                  : []
              }
              status={labelOf(PERSON_STATUS_LABELS, current.status)}
              title={current.name}
            />
          ) : null
        }
        label="Person"
        loading={record.isOpen && !current && loading}
        onClose={() => void record.close()}
        onTabChange={(tab) => void record.setTab(tab)}
        open={record.isOpen}
        stats={
          current ? (
            <EntityStats
              stats={[
                { label: "Email", value: <span className="truncate">{current.email}</span> },
                { label: "Employment", value: labelOf(EMPLOYMENT_LABELS, current.employment) },
                { label: "Checks", value: count.all ? `${count.done} of ${count.all}` : "None" },
                { label: "Started", value: shortDate(current.started_at) ?? "—" },
              ]}
            />
          ) : null
        }
        tab={record.tab}
        tabs={[
          {
            id: "overview",
            label: "Overview",
            content: current ? (
              <EntitySection label="Details">
                <DetailList columns={2}>
                  <DetailRow label="Name">
                    <TextDetail
                      onSave={(value) => value && set({ name: value })}
                      spec={PERSON_FIELDS.name}
                      value={current.name}
                    />
                  </DetailRow>
                  <DetailRow label="Email">
                    <TextDetail
                      onSave={(value) => value && set({ email: value.toLowerCase() })}
                      spec={PERSON_FIELDS.email}
                      value={current.email}
                    />
                  </DetailRow>
                  <DetailRow label="Title">
                    <TextDetail
                      onSave={(value) => set({ title: value })}
                      spec={PERSON_FIELDS.title}
                      value={current.title}
                    />
                  </DetailRow>
                  <DetailRow label="Department">
                    <TextDetail
                      onSave={(value) => set({ department: value })}
                      spec={PERSON_FIELDS.department}
                      value={current.department}
                    />
                  </DetailRow>
                  <DetailRow label="Manager">
                    <SearchDetail
                      label="Manager"
                      none="No manager"
                      onSave={(value) => set({ manager_person_id: value })}
                      options={people
                        .filter((person) => person.id !== current.id && !person.archived_at)
                        .map((person) => ({
                          value: person.id,
                          label: person.name,
                          mark: <PersonMark memberOf={memberOf} person={person} />,
                        }))}
                      placeholder="Search people…"
                      value={current.manager_person_id}
                    />
                  </DetailRow>
                  <DetailRow label="Employment">
                    <ChoiceDetail
                      label="Employment"
                      onSave={(value) => value && set({ employment: value })}
                      options={EMPLOYMENTS.map((value) => ({
                        value,
                        label: labelOf(EMPLOYMENT_LABELS, value),
                      }))}
                      value={current.employment}
                    />
                  </DetailRow>
                  <DetailRow label="Status">
                    <ChoiceDetail
                      label="Status"
                      onSave={(value) => value && set({ status: value })}
                      options={PERSON_STATUSES.map((value) => ({
                        value,
                        label: labelOf(PERSON_STATUS_LABELS, value),
                      }))}
                      value={current.status}
                    />
                  </DetailRow>
                  <DetailRow label="Started">
                    <DayDetail
                      label="Started"
                      onSave={(value) => set({ started_at: value })}
                      value={current.started_at}
                    />
                  </DetailRow>
                </DetailList>
                {current.user_id ? (
                  <p className="text-pretty text-muted-foreground">A member of this workspace.</p>
                ) : null}
              </EntitySection>
            ) : null,
          },
          {
            id: "checks",
            label: "Checks",
            count: mine.length,
            content: current ? (
              <SheetList<PersonCheck>
                columns={checkColumns({ now })}
                empty="No checks recorded yet."
                getRowId={(row) => row.id}
                label="Checks"
                rows={mine}
                summary={count.all ? `${count.done} of ${count.all} done` : "No checks"}
              />
            ) : null,
          },
          {
            id: "devices",
            label: "Devices",
            count: enrolled,
            content: current ? (
              <SheetList
                actions={
                  current.user_id === userId && myDevices.length === 0 ? (
                    <DesktopDownloadLink />
                  ) : null
                }
                columns={deviceColumns({ now })}
                empty={
                  current.user_id === userId
                    ? `No devices yet. ${DESKTOP_DEVICE_HINT}`
                    : "No devices yet. They show once this person signs in to the Comp AI desktop app."
                }
                getRowId={(row) => row.id}
                label="Devices"
                onRowClick={(row) => void openRecord("device", row.id)}
                rows={myDevices}
                summary={counted(enrolled, "device")}
              />
            ) : null,
          },
          {
            id: "tasks",
            label: "Tasks",
            count: myTasks.length,
            content: current ? (
              <SheetList
                actions={
                  <EntityAction onClick={() => void openCreate("task", `person:${current.id}`)}>
                    Add task
                  </EntityAction>
                }
                columns={personTaskColumns({ memberOf })}
                empty="No tasks for this person."
                getRowId={(row) => row.id}
                label="Tasks"
                onRowClick={(row) => void openRecord("task", row.id)}
                rows={myTasks}
                summary={counted(myTasks.length, "task")}
              />
            ) : null,
          },
        ]}
      />
      {current ? (
        <>
          {/* Mounted while open, so each check starts from a blank form. */}
          {recording ? (
            <RecordCheckDialog
              onClose={() => setRecording(false)}
              open
              personId={current.id}
              workspaceId={workspaceId}
            />
          ) : null}
          <ConfirmDialog
            confirmLabel="Mark as left"
            description="Their status becomes Leaving, and Comp AI opens the departure tasks: revoke their access and collect or wipe their devices."
            onConfirm={() => {
              set({ status: "leaving", left_at: new Date().toISOString() });
              setLeaving(false);
            }}
            onOpenChange={setLeaving}
            open={leaving}
            title={`Mark ${current.name} as left?`}
          />
        </>
      ) : null}
    </>
  );
}

/** Records one check on a person: its kind, outcome, date, expiry and an optional file. */
function RecordCheckDialog({
  open,
  onClose,
  personId,
  workspaceId,
}: {
  open: boolean;
  onClose: () => void;
  personId: string;
  workspaceId: string;
}) {
  const record = useMutation({
    ...recordCheckMutation,
    onSuccess: () => {
      onClose();
      toast.success("Check recorded");
    },
  });

  const [file, setFile] = useState<File | null>(null);

  const form = useForm({
    defaultValues: { kind: "background_check", status: "passed", decided_on: "", valid_until: "" },
    validationLogic: revalidateLogic({ mode: "blur", modeAfterSubmission: "change" }),
    onSubmit: async ({ value }) => {
      await record
        .mutateAsync({
          workspaceId,
          personId,
          input: {
            kind: value.kind,
            status: value.status,
            subject_id: null,
            decided_at: dayToIso(value.decided_on || null) ?? new Date().toISOString(),
            valid_until: dayToIso(value.valid_until || null),
            file,
          },
        })
        .catch(() => undefined);
    },
  });

  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(submitting) => (
        <ConfirmDialog
          confirmLabel="Record check"
          description="It counts toward the person's checks and the controls that need it."
          error={record.error?.message}
          form
          onConfirm={() => void form.handleSubmit()}
          onOpenChange={(next) => {
            if (!next) onClose();
          }}
          open={open}
          pending={submitting}
          title="Record a check"
        >
          <div className="flex flex-col gap-4">
            <div className="@container/fields">
              <div className="grid grid-cols-1 gap-4 @min-[42rem]/fields:grid-cols-2">
                <form.Field name="kind">
                  {(field) => (
                    <Field>
                      <FieldLabel>Check</FieldLabel>
                      <ChoiceDetail
                        field
                        label="Check"
                        onSave={(next) => field.handleChange(next ?? "background_check")}
                        options={PERSON_CHECK_KINDS.filter((kind) => kind !== "device").map(
                          (value) => ({
                            value,
                            label: labelOf(CHECK_KIND_LABELS, value),
                          }),
                        )}
                        value={field.state.value}
                      />
                    </Field>
                  )}
                </form.Field>
                <form.Field name="status">
                  {(field) => (
                    <Field>
                      <FieldLabel>Outcome</FieldLabel>
                      <ChoiceDetail
                        field
                        label="Outcome"
                        onSave={(next) => field.handleChange(next ?? "passed")}
                        options={PERSON_CHECK_STATUSES.filter((status) => status !== "expired").map(
                          (value) => ({
                            value,
                            label: labelOf(CHECK_STATUS_LABELS, value),
                          }),
                        )}
                        value={field.state.value}
                      />
                    </Field>
                  )}
                </form.Field>
                <form.Field name="decided_on">
                  {(field) => <DateField field={field} label="Date" placeholder="Today" />}
                </form.Field>
                <form.Field name="valid_until">
                  {(field) => <DateField field={field} label="Expires" placeholder="Never" />}
                </form.Field>
              </div>
            </div>
            <Field>
              <FieldLabel htmlFor="check-file">File</FieldLabel>
              <Input
                accept="application/pdf,image/png,image/jpeg,text/csv,text/plain"
                id="check-file"
                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                type="file"
              />
            </Field>
          </div>
        </ConfirmDialog>
      )}
    </form.Subscribe>
  );
}

/** A person's checks: kind, state, date and expiry. */
function checkColumns({ now }: { readonly now: Date }): readonly EntityTableColumn<PersonCheck>[] {
  return [
    {
      id: "kind",
      header: "Check",
      width: "34%",
      cell: (row) => <span className="truncate">{labelOf(CHECK_KIND_LABELS, row.kind)}</span>,
    },
    {
      id: "status",
      header: "State",
      cell: (row) => (
        <Word muted={!isCountingCheck(row, now)}>
          {row.valid_until && new Date(row.valid_until) <= now
            ? "Expired"
            : labelOf(CHECK_STATUS_LABELS, row.status)}
        </Word>
      ),
    },
    { id: "date", header: "Date", cell: (row) => shortDate(row.decided_at) ?? "—" },
    { id: "expiry", header: "Expires", cell: (row) => shortDate(row.valid_until) ?? "—" },
  ];
}

/** A person's devices: name, state, checks and last check-in. */
function deviceColumns({ now }: { readonly now: Date }): readonly EntityTableColumn<Device>[] {
  return [
    {
      id: "name",
      header: "Device",
      width: "34%",
      cell: (row) => (
        <span className="truncate select-text" title={row.hostname}>
          {row.name}
        </span>
      ),
    },
    {
      id: "state",
      header: "Status",
      cell: (row) => <DeviceStateMark state={deviceState(row, now)} />,
    },
    {
      id: "checks",
      header: "Checks",
      cell: (row) => {
        const { passed, all } = checkTally(row);

        return (
          <span className="truncate tabular-nums text-muted-foreground">
            {all ? `${passed} of ${all} pass` : "—"}
          </span>
        );
      },
    },
    {
      id: "check_in",
      header: "Last check-in",
      cell: (row) => <CheckInTime value={row.last_check_in_at} />,
    },
  ];
}

/** A person's tasks. */
function personTaskColumns({
  memberOf,
}: {
  readonly memberOf: (id: string | null) => Member | null;
}): readonly EntityTableColumn<Task>[] {
  return [
    {
      id: "title",
      header: "Title",
      width: "44%",
      cell: (row) => <span className="truncate">{row.title}</span>,
    },
    { id: "status", header: "Status", cell: (row) => labelOf(TASK_STATUS_LABELS, row.status) },
    {
      id: "assignee",
      header: "Assignee",
      cell: (row) => <MemberCell member={memberOf(row.assignee_user_id)} />,
    },
    { id: "due", header: "Due", cell: (row) => <DueDate value={row.due_at} /> },
  ];
}
