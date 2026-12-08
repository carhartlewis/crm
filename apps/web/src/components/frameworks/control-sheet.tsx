import { type RecordTaskRow, recordTaskRows } from "../../lib/compliance/tasks.ts";
import type { EntityTableColumn } from "@comp/ui/patterns/entity-sheet";
import { CONTROL_STATUSES, PROOF_SUMMARY_MAX } from "@comp/core/compliance";
import { fieldError } from "@comp/core/records";
import { Button } from "@comp/ui/components/button";
import { Field, FieldLabel } from "@comp/ui/components/field";
import { Input } from "@comp/ui/components/input";
import { Textarea } from "@comp/ui/components/textarea";
import { ConfirmDialog } from "@comp/ui/patterns/confirm-dialog";
import {
  EntityAction,
  EntityHeader,
  EntitySection,
  EntitySheet,
} from "@comp/ui/patterns/entity-sheet";
import { SkeletonLine } from "@comp/ui/patterns/skeleton-lines";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { FileViewer } from "../files/file-viewer.tsx";
import {
  addProofMutation,
  proofFileUrl,
  revokeProofMutation,
} from "../../lib/compliance/evidence.ts";
import { mappingsOfControl } from "../../lib/compliance/derive.ts";
import { CONTROL_FIELDS, PROOF_SUMMARY_FIELD } from "../../lib/compliance/fields.ts";
import { controlDetailQuery, controlsCollection } from "../../lib/compliance/frameworks.ts";
import {
  CONTROL_STATUS_LABELS,
  EVIDENCE_STATUS_LABELS,
  FREQUENCY_LABELS,
  labelOf,
  RELATIONSHIP_LABELS,
  SEVERITY_LABELS,
  SIGNAL_OUTCOME_LABELS,
  TASK_STATUS_LABELS,
} from "../../lib/compliance/labels.ts";
import type {
  Control,
  ControlSignal,
  Evidence,
  EvidenceProof,
  Framework,
  Requirement,
  RequirementControl,
} from "../../lib/compliance/rows.ts";

import { useOpenCreate } from "../../lib/create-sheet.ts";
import { signalRecord } from "../../lib/compliance/pentest-rules.ts";
import { useOpenRecord, useRecordSheet } from "../../lib/records.ts";
import {
  counted,
  MemberDetail,
  SheetList,
  shortDate,
  useSave,
} from "../compliance/sheet-parts.tsx";
import {
  type Member,
  byId,
  useControls,
  useEvidence,
  useEvidenceControls,
  useFrameworks,
  useMembers,
  useProofs,
  useRequirementControls,
  useRequirements,
  useSignals,
  useTasks,
} from "../compliance/use-compliance.ts";
import { ControlState, DueDate, MemberCell, Word } from "../compliance/visuals.tsx";
import { RecordAgentTab, useRecordChat } from "../records/agent-tab.tsx";
import { CaptureProof } from "./capture-proof.tsx";
import {
  ChoiceDetail,
  DetailList,
  DetailRow,
  ProseDetail,
  StaticDetail,
} from "../records/detail-fields.tsx";

/** A requirement that maps a control, with its link and framework. */
interface Mapping {
  readonly link: RequirementControl;
  readonly requirement: Requirement;
  readonly framework: Framework;
}

/**
 * A control's sheet (`?sheet=control:<id>`), mounted once in the shell (spec 4.9): its text and
 * state, its evidence and proofs, its signals, the requirements that map it, its tasks and its
 * agent. Members change status, owner and notes; the hub derives the rest.
 */
export default function ControlSheet({
  userId,
  workspaceId,
}: {
  userId: string;
  workspaceId: string;
}) {
  const record = useRecordSheet("control");
  const { rows: controls, loading } = useControls(workspaceId);
  const { rows: evidence } = useEvidence(workspaceId);
  const { rows: evidenceLinks } = useEvidenceControls(workspaceId);
  const { rows: proofs } = useProofs(workspaceId);
  const { rows: signals } = useSignals(workspaceId);
  const { rows: requirements } = useRequirements(workspaceId);
  const { rows: links } = useRequirementControls(workspaceId);
  const { rows: frameworks } = useFrameworks(workspaceId);
  const { rows: tasks } = useTasks(workspaceId);
  const { members, memberOf } = useMembers(workspaceId);
  const openRecord = useOpenRecord();
  const openCreate = useOpenCreate();
  const current = controls.find((row) => row.id === record.id);
  const { set } = useSave<Control>(controlsCollection(workspaceId), current?.id ?? null);
  const [notApplicable, setNotApplicable] = useState(false);
  const [proving, setProving] = useState<Evidence | null>(null);
  const agent = useRecordChat({ kind: "control", recordId: record.id ?? "", userId, workspaceId });
  const detail = useQuery({ ...controlDetailQuery(record.id ?? ""), enabled: record.id !== null });

  const evidenceById = byId(evidence);

  const items = current
    ? evidenceLinks
        .filter((link) => link.control_id === current.id)
        .flatMap((link) => evidenceById.get(link.evidence_id) ?? [])
        .toSorted((left, right) => left.code.localeCompare(right.code))
    : [];

  const mySignals = current
    ? signals
        .filter((signal) => signal.scf_control_id === current.scf_id && signal.outcome !== "void")
        .toSorted((left, right) => right.observed_at.localeCompare(left.observed_at))
    : [];

  // Removed requirements and links leave the list, as they leave the score (ADR 0067).
  const mapped: readonly Mapping[] = current
    ? mappingsOfControl(current.id, frameworks, requirements, links)
    : [];

  const myTasks = current
    ? recordTaskRows(tasks).filter((row) => row.control_id === current.id)
    : [];

  return (
    <>
      <EntitySheet
        header={
          current ? (
            <EntityHeader
              leading={<span className="font-mono text-sm tabular-nums">{current.scf_id}</span>}
              status={<ControlState state={current.state} />}
              title={current.name}
            />
          ) : null
        }
        label="Control"
        loading={record.isOpen && !current && loading}
        onClose={() => void record.close()}
        onTabChange={(tab) => void record.setTab(tab)}
        open={record.isOpen}
        facts={
          current
            ? [
                { kind: "status", label: "State", value: <ControlState state={current.state} /> },
                {
                  kind: "status",
                  label: "Status",
                  value: labelOf(CONTROL_STATUS_LABELS, current.status),
                },
                {
                  kind: "count",
                  label: "Evidence",
                  value: labelOf(EVIDENCE_STATUS_LABELS, current.evidence_status),
                },
                { kind: "count", label: "Open findings", value: String(current.open_signals) },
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
                <EntitySection label="Description">
                  {detail.data ? (
                    <p className="whitespace-pre-wrap text-pretty leading-5 select-text">
                      {detail.data.description}
                    </p>
                  ) : detail.isError ? (
                    <p className="text-pretty text-muted-foreground">{detail.error.message}</p>
                  ) : (
                    <SkeletonLine width="64" />
                  )}
                  {detail.data?.question ? (
                    <p className="text-pretty text-muted-foreground leading-5 select-text">
                      {detail.data.question}
                    </p>
                  ) : null}
                </EntitySection>
                <EntitySection label="Details">
                  <DetailList columns={2}>
                    <DetailRow label="Status">
                      <ChoiceDetail
                        label="Status"
                        onSave={(value) => {
                          if (value === "not_applicable") setNotApplicable(true);
                          else if (value) set({ status: value, not_applicable_reason: null });
                        }}
                        options={CONTROL_STATUSES.map((value) => ({
                          value,
                          label: labelOf(CONTROL_STATUS_LABELS, value),
                        }))}
                        value={current.status}
                      />
                    </DetailRow>
                    <DetailRow label="Owner">
                      <MemberDetail
                        label="Owner"
                        members={members}
                        none="No owner"
                        onSave={(value) => set({ owner_user_id: value })}
                        value={current.owner_user_id}
                      />
                    </DetailRow>
                    <DetailRow label="State">
                      <span className="flex min-w-0 px-2 py-1">
                        <ControlState state={current.state} />
                      </span>
                    </DetailRow>
                    <DetailRow label="Weight">
                      <StaticDetail>{String(current.weight)}</StaticDetail>
                    </DetailRow>
                    <DetailRow label="Cadence">
                      <StaticDetail>{current.cadence}</StaticDetail>
                    </DetailRow>
                    <DetailRow label="Evidence due">
                      <StaticDetail>{shortDate(current.evidence_due_at)}</StaticDetail>
                    </DetailRow>
                    {current.accepted_until ? (
                      <DetailRow label="Accepted until">
                        <StaticDetail>{shortDate(current.accepted_until)}</StaticDetail>
                      </DetailRow>
                    ) : null}
                    {current.not_applicable_reason ? (
                      <DetailRow label="Not applicable">
                        <StaticDetail>{current.not_applicable_reason}</StaticDetail>
                      </DetailRow>
                    ) : null}
                  </DetailList>
                </EntitySection>
                <EntitySection label="Notes">
                  <ProseDetail
                    onSave={(value) => set({ notes: value })}
                    placeholder="How this control works here…"
                    spec={CONTROL_FIELDS.notes}
                    value={current.notes}
                  />
                </EntitySection>
              </>
            ) : null,
          },
          {
            id: "evidence",
            label: "Evidence",
            count: items.length,
            content: current ? (
              <div className="flex flex-col">
                {items.length === 0 ? (
                  <p className="px-5 py-8 text-center text-muted-foreground">
                    This control needs no proof.
                  </p>
                ) : (
                  items.map((item) => (
                    <EvidenceItem
                      item={item}
                      key={item.id}
                      onAdd={() => setProving(item)}
                      proofs={proofs.filter((proof) => proof.evidence_id === item.id)}
                      workspaceId={workspaceId}
                    />
                  ))
                )}
              </div>
            ) : null,
          },
          {
            id: "findings",
            label: "Findings",
            count: mySignals.filter((signal) => signal.outcome === "fail").length,
            content: current ? (
              <SheetList
                columns={signalColumns()}
                empty="No findings for this control."
                getRowId={(row) => row.id}
                label="Findings"
                onRowClick={(row) => {
                  const source = signalRecord(row);

                  if (source) void openRecord(source.kind, source.id);
                }}
                rows={mySignals}
                summary={counted(mySignals.length, "signal")}
              />
            ) : null,
          },
          {
            id: "frameworks",
            label: "Frameworks",
            count: mapped.length,
            content: current ? (
              <SheetList
                columns={mappingColumns()}
                empty="No active framework maps this control."
                getRowId={(row) => row.requirement.id}
                label="Frameworks"
                onRowClick={(row) => void openRecord("framework", row.framework.id)}
                rows={mapped}
                summary={counted(mapped.length, "requirement")}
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
                  <EntityAction onClick={() => void openCreate("task", `control:${current.id}`)}>
                    Add task
                  </EntityAction>
                }
                columns={controlTaskColumns({ memberOf })}
                empty="No tasks for this control."
                getRowId={(row) => row.key}
                label="Tasks"
                onRowClick={(row) => void openRecord("task", row.taskId)}
                rows={myTasks}
                summary={counted(myTasks.length, "task")}
              />
            ) : null,
          },
          {
            id: "agent",
            label: "Agent",
            onIntent: () => agent.warm(),
            content: current ? (
              <RecordAgentTab
                name={current.name}
                key={current.id}
                kind="control"
                recordId={current.id}
                userId={userId}
                workspaceId={workspaceId}
              />
            ) : null,
          },
        ]}
      />
      {current && notApplicable ? (
        <NotApplicableDialog
          name={current.scf_id}
          onClose={() => setNotApplicable(false)}
          onSave={(reason) => {
            set({ status: "not_applicable", not_applicable_reason: reason });
            setNotApplicable(false);
          }}
        />
      ) : null}
      {proving ? (
        <AddProofDialog item={proving} onClose={() => setProving(null)} workspaceId={workspaceId} />
      ) : null}
    </>
  );
}

/** One evidence item: its state and frequency, its proofs, and Add proof. */
function EvidenceItem({
  item,
  proofs,
  onAdd,
  workspaceId,
}: {
  item: Evidence;
  proofs: readonly EvidenceProof[];
  onAdd: () => void;
  workspaceId: string;
}) {
  const revoke = useMutation({
    ...revokeProofMutation,
    onSuccess: () => toast.success("Proof revoked"),
    onError: (error) => toast.error(error.message),
  });

  const [viewingId, setViewingId] = useState<string | null>(null);

  const shown = proofs.toSorted((left, right) =>
    right.collected_at.localeCompare(left.collected_at),
  );

  // A proof revoked while it is open closes its viewer: a revoked file is no longer served.
  const viewed = shown.find((proof) => proof.id === viewingId && !proof.revoked_at);

  return (
    <>
      <EntitySection
        action={
          item.not_applicable_reason ? null : (
            <Button onClick={onAdd} size="sm" variant="outline">
              Add proof
            </Button>
          )
        }
        aside={`${labelOf(EVIDENCE_STATUS_LABELS, item.status)} · ${labelOf(FREQUENCY_LABELS, item.frequency)}`}
        label={`${item.code} ${item.name}`}
      >
        {shown.length === 0 ? (
          <p className="text-muted-foreground">
            {item.not_applicable_reason
              ? `Not applicable: ${item.not_applicable_reason}`
              : "No proof yet."}
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {shown.map((proof) => (
              <li
                className="flex min-w-0 flex-col gap-0.5"
                data-revoked={proof.revoked_at ? true : undefined}
                key={proof.id}
              >
                <div className="flex min-w-0 items-center gap-3">
                  <span
                    className="min-w-0 flex-1 truncate select-text data-[revoked]:line-through"
                    data-revoked={proof.revoked_at ? true : undefined}
                  >
                    {proof.summary}
                  </span>
                  <span className="shrink-0 text-muted-foreground tabular-nums">
                    {proof.revoked_at
                      ? "Revoked"
                      : proof.valid_until
                        ? `Valid to ${shortDate(proof.valid_until)}`
                        : shortDate(proof.collected_at)}
                  </span>
                  {proof.capture_id && proof.origin_kind !== "member" && !proof.revoked_at ? (
                    <button
                      className="shrink-0 text-muted-foreground outline-none pointer-fine:hover:underline focus-visible:underline"
                      onClick={() => setViewingId(proof.id)}
                      type="button"
                    >
                      PDF
                    </button>
                  ) : null}
                  {proof.origin_kind === "member" && !proof.revoked_at ? (
                    <>
                      <button
                        className="shrink-0 text-muted-foreground outline-none pointer-fine:hover:underline focus-visible:underline"
                        onClick={() => setViewingId(proof.id)}
                        type="button"
                      >
                        {proof.capture_id ? "PDF" : "File"}
                      </button>
                      <button
                        className="shrink-0 text-muted-foreground outline-none pointer-fine:hover:underline focus-visible:underline"
                        onClick={() =>
                          revoke.mutate({
                            workspaceId,
                            proofId: proof.id,
                            reason: "Revoked by a member",
                          })
                        }
                        type="button"
                      >
                        Revoke
                      </button>
                    </>
                  ) : null}
                </div>
                {proof.capture_id && !proof.revoked_at ? (
                  <CaptureProof captureId={proof.capture_id} />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </EntitySection>
      {viewed ? (
        <FileViewer
          file={{ url: proofFileUrl(viewed.id), title: viewed.summary }}
          onClose={() => setViewingId(null)}
        />
      ) : null}
    </>
  );
}

/** A control marked not applicable needs a reason (spec 5.2). */
function NotApplicableDialog({
  name,
  onSave,
  onClose,
}: {
  name: string;
  onSave: (reason: string) => void;
  onClose: () => void;
}) {
  const form = useForm({
    defaultValues: { reason: "" },
    validationLogic: revalidateLogic({ mode: "blur", modeAfterSubmission: "change" }),
    onSubmit: ({ value }) => onSave(value.reason.trim()),
  });

  return (
    <ConfirmDialog
      confirmLabel="Mark not applicable"
      description="It leaves every framework's score. Say why, for your auditor."
      form
      onConfirm={() => void form.handleSubmit()}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
      title={`${name} does not apply?`}
    >
      <form.Field
        name="reason"
        validators={{
          onDynamic: ({ value }) =>
            value.trim()
              ? fieldError(CONTROL_FIELDS.not_applicable_reason, value)
              : "Say why it does not apply",
        }}
      >
        {(field) => (
          <Field data-invalid={field.state.meta.errors.length > 0 || undefined}>
            <FieldLabel htmlFor="na-reason">Reason</FieldLabel>
            <Textarea
              id="na-reason"
              onBlur={field.handleBlur}
              onChange={(event) => field.handleChange(event.target.value)}
              placeholder="We have no offices: every employee works remotely."
              value={field.state.value}
            />
          </Field>
        )}
      </form.Field>
    </ConfirmDialog>
  );
}

/** Adds a member proof: a summary, and a file or none for an attestation. */
function AddProofDialog({
  item,
  workspaceId,
  onClose,
}: {
  item: Evidence;
  workspaceId: string;
  onClose: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);

  const add = useMutation({
    ...addProofMutation,
    onSuccess: () => {
      onClose();
      toast.success("Proof added");
    },
  });

  const form = useForm({
    defaultValues: { summary: "" },
    validationLogic: revalidateLogic({ mode: "blur", modeAfterSubmission: "change" }),
    onSubmit: async ({ value }) => {
      await add
        .mutateAsync({
          workspaceId,
          evidenceId: item.id,
          input: { summary: value.summary.trim(), file },
        })
        .catch(() => undefined);
    },
  });

  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(submitting) => (
        <ConfirmDialog
          confirmLabel="Add proof"
          description="Upload a file, or leave it empty to attest that the control works."
          error={add.error?.message}
          form
          onConfirm={() => void form.handleSubmit()}
          onOpenChange={(open) => {
            if (!open) onClose();
          }}
          open
          pending={submitting}
          title={`Proof for ${item.code}`}
        >
          <div className="flex flex-col gap-4">
            <form.Field
              name="summary"
              validators={{
                onDynamic: ({ value }) =>
                  value.trim()
                    ? fieldError(PROOF_SUMMARY_FIELD, value)
                    : `Describe the proof in at most ${PROOF_SUMMARY_MAX} characters`,
              }}
            >
              {(field) => (
                <Field data-invalid={field.state.meta.errors.length > 0 || undefined}>
                  <FieldLabel htmlFor="proof-summary">Summary</FieldLabel>
                  <Textarea
                    id="proof-summary"
                    maxLength={PROOF_SUMMARY_MAX}
                    onBlur={field.handleBlur}
                    onChange={(event) => field.handleChange(event.target.value)}
                    placeholder="Q4 access review, signed off by the CTO."
                    value={field.state.value}
                  />
                </Field>
              )}
            </form.Field>
            <Field>
              <FieldLabel htmlFor="proof-file">File</FieldLabel>
              <Input
                accept="application/pdf,image/png,image/jpeg,text/csv,text/plain"
                id="proof-file"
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

/** A control's signals: source, outcome, severity and fix-by. */
function signalColumns(): readonly EntityTableColumn<ControlSignal>[] {
  return [
    {
      id: "source",
      header: "Source",
      width: "30%",
      cell: (row) => <span className="truncate">{row.proof_summary ?? row.source_kind}</span>,
    },
    {
      id: "outcome",
      header: "Outcome",
      cell: (row) => (
        <Word muted={row.outcome !== "fail"}>{labelOf(SIGNAL_OUTCOME_LABELS, row.outcome)}</Word>
      ),
    },
    {
      id: "severity",
      header: "Severity",
      cell: (row) => labelOf(SEVERITY_LABELS, row.severity) ?? "—",
    },
    {
      id: "fix",
      header: "Fix by",
      cell: (row) => <DueDate done={row.outcome !== "fail"} value={row.fix_by} />,
    },
  ];
}

/** The requirements that map a control, with their relation. */
function mappingColumns(): readonly EntityTableColumn<Mapping>[] {
  return [
    {
      id: "framework",
      header: "Framework",
      width: "26%",
      cell: (row) => <span className="truncate">{row.framework.name}</span>,
    },
    {
      id: "code",
      header: "Requirement",
      width: "44%",
      cell: (row) => (
        <span className="truncate">{`${row.requirement.code}${row.requirement.name ? ` ${row.requirement.name}` : ""}`}</span>
      ),
    },
    {
      id: "relation",
      header: "Relation",
      cell: (row) => labelOf(RELATIONSHIP_LABELS, row.link.relationship),
    },
  ];
}

/** A control's tasks. */
function controlTaskColumns({
  memberOf,
}: {
  readonly memberOf: (id: string | null) => Member | null;
}): readonly EntityTableColumn<RecordTaskRow>[] {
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
