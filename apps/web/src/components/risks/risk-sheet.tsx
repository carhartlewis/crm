import { RISK_FIELDS } from "@comp/core/records";
import type { EntityTableColumn } from "@comp/ui/patterns/entity-sheet";
import { RISK_STATUSES, RISK_TREATMENTS } from "@comp/core/compliance";
import { Field, FieldLabel } from "@comp/ui/components/field";
import { Textarea } from "@comp/ui/components/textarea";
import { ConfirmDialog } from "@comp/ui/patterns/confirm-dialog";
import {
  EntityAction,
  EntityHeader,
  EntitySection,
  EntitySheet,
} from "@comp/ui/patterns/entity-sheet";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import {
  labelOf,
  RISK_SOURCE_LABELS,
  RISK_STATUS_LABELS,
  TREATMENT_LABELS,
} from "../../lib/compliance/labels.ts";
import {
  acceptRiskMutation,
  activeAcceptance,
  acceptanceDayError,
  revokeAcceptanceMutation,
  riskControlsMutation,
  riskScore,
  risksCollection,
} from "../../lib/compliance/risks.ts";
import type { Control, Risk, RiskAcceptance, RiskControl } from "../../lib/compliance/rows.ts";
import { useOpenRecord, useRecordSheet } from "../../lib/records.ts";
import { DateField } from "../date-field.tsx";
import { ControlPicker, pickableControls } from "../compliance/control-picker.tsx";
import {
  counted,
  DayDetail,
  MemberDetail,
  SheetList,
  shortDate,
  useSave,
} from "../compliance/sheet-parts.tsx";
import {
  type Member,
  byId,
  isManager,
  useControls,
  useMembers,
  useRiskAcceptances,
  useRiskControls,
  useRisks,
} from "../compliance/use-compliance.ts";
import {
  ControlState,
  MemberAvatar,
  MemberCell,
  RecordLink,
  Word,
} from "../compliance/visuals.tsx";
import { RecordAgentTab, useRecordChat } from "../records/agent-tab.tsx";
import {
  ChoiceDetail,
  DetailList,
  DetailRow,
  ProseDetail,
  TextDetail,
} from "../records/detail-fields.tsx";
import { IMPACTS, LEVELS } from "./create-risk-sheet.tsx";
import { useMinuteClock } from "../../lib/minute-clock.ts";

const levelOf = (value: string | null) => (value ? Number(value) : null);

/** A score with its parts, "12 (3 × 4)", or "Not scored". */
const score = (likelihood: number | null, impact: number | null) => {
  const value = riskScore(likelihood, impact);

  return value === null ? "Not scored" : `${value} (${likelihood} × ${impact})`;
};

/**
 * A risk's sheet (`?sheet=risk:<id>`), mounted once in the shell (spec 4.8): scores and
 * treatment, the controls it threatens, its acceptances and its agent. Only owners and admins
 * accept a risk.
 */
export default function RiskSheet({
  userId,
  workspaceId,
}: {
  userId: string;
  workspaceId: string;
}) {
  const record = useRecordSheet("risk");
  const { rows: risks, loading } = useRisks(workspaceId);
  const { rows: links } = useRiskControls(workspaceId);
  const { rows: controls } = useControls(workspaceId);
  const { rows: acceptances } = useRiskAcceptances(workspaceId);
  const { members, memberOf, roleOf } = useMembers(workspaceId);
  const openRecord = useOpenRecord();
  const current = risks.find((row) => row.id === record.id);
  const { set } = useSave<Risk>(risksCollection(workspaceId), current?.id ?? null);
  const [accepting, setAccepting] = useState(false);
  const agent = useRecordChat({ kind: "risk", recordId: record.id ?? "", userId, workspaceId });
  // Spec 12: only owners and admins accept, archive and restore.
  const canAccept = isManager(roleOf(userId));
  const now = new Date(useMinuteClock());

  const saveControls = useMutation({
    ...riskControlsMutation,
    onError: (error) => toast.error(error.message),
  });

  const revoke = useMutation({
    ...revokeAcceptanceMutation,
    onSuccess: () => toast.success("Acceptance revoked"),
    onError: (error) => toast.error(error.message),
  });

  const controlsById = byId(controls);
  const myLinks = current ? links.filter((link) => link.risk_id === current.id) : [];

  const myAcceptances = current
    ? acceptances
        .filter((acceptance) => acceptance.risk_id === current.id)
        .toSorted((left, right) => right.created_at.localeCompare(left.created_at))
    : [];

  const accepted = current ? activeAcceptance(acceptances, current.id, now) : undefined;
  const owner = memberOf(current?.owner_user_id);

  const levelRow = (
    label: string,
    column: "inherent_likelihood" | "inherent_impact" | "residual_likelihood" | "residual_impact",
    options: typeof LEVELS,
  ) =>
    current ? (
      <DetailRow label={label}>
        <ChoiceDetail
          label={label}
          none="Not scored"
          onSave={(value) => set({ [column]: levelOf(value) })}
          options={options}
          value={current[column] === null ? null : String(current[column])}
        />
      </DetailRow>
    ) : null;

  return (
    <>
      <EntitySheet
        header={
          current ? (
            <EntityHeader
              actions={
                canAccept && current.status === "open" ? (
                  <EntityAction onClick={() => setAccepting(true)}>Accept</EntityAction>
                ) : null
              }
              menu={
                canAccept
                  ? [
                      current.archived_at
                        ? {
                            id: "restore",
                            label: "Restore",
                            onSelect: () => set({ archived_at: null }),
                          }
                        : {
                            id: "archive",
                            label: "Archive",
                            onSelect: () => set({ archived_at: new Date().toISOString() }),
                          },
                    ]
                  : []
              }
              status={
                accepted
                  ? `Accepted until ${shortDate(accepted.expires_at)}`
                  : labelOf(RISK_STATUS_LABELS, current.status)
              }
              title={current.title}
            />
          ) : null
        }
        label="Risk"
        loading={record.isOpen && !current && loading}
        onClose={() => void record.close()}
        onTabChange={(tab) => void record.setTab(tab)}
        open={record.isOpen}
        facts={
          current
            ? [
                {
                  kind: "status",
                  label: "Inherent",
                  value: score(current.inherent_likelihood, current.inherent_impact),
                },
                {
                  kind: "status",
                  label: "Residual",
                  value: score(current.residual_likelihood, current.residual_impact),
                },
                {
                  kind: "status",
                  label: "Treatment",
                  value: labelOf(TREATMENT_LABELS, current.treatment),
                },
                {
                  kind: "person",
                  label: "Owner",
                  value: owner ? (
                    <>
                      <MemberAvatar member={owner} />
                      <span className="truncate">{owner.name}</span>
                    </>
                  ) : (
                    "—"
                  ),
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
                <EntitySection label="Details">
                  <DetailList columns={2}>
                    <DetailRow label="Title">
                      <TextDetail
                        onSave={(value) => value && set({ title: value })}
                        spec={RISK_FIELDS.title}
                        value={current.title}
                      />
                    </DetailRow>
                    <DetailRow label="SCF risk">
                      <TextDetail
                        onSave={(value) => set({ scf_risk_id: value?.toUpperCase() ?? null })}
                        spec={RISK_FIELDS.scf_risk_id}
                        value={current.scf_risk_id}
                      />
                    </DetailRow>
                    {levelRow("Likelihood", "inherent_likelihood", LEVELS)}
                    {levelRow("Impact", "inherent_impact", IMPACTS)}
                    {levelRow("Residual likelihood", "residual_likelihood", LEVELS)}
                    {levelRow("Residual impact", "residual_impact", IMPACTS)}
                    <DetailRow label="Treatment">
                      <ChoiceDetail
                        label="Treatment"
                        onSave={(value) => value && set({ treatment: value })}
                        options={RISK_TREATMENTS.map((value) => ({
                          value,
                          label: labelOf(TREATMENT_LABELS, value),
                        }))}
                        value={current.treatment}
                      />
                    </DetailRow>
                    <DetailRow label="Status">
                      <ChoiceDetail
                        label="Status"
                        onSave={(value) => value && set({ status: value })}
                        options={RISK_STATUSES.map((value) => ({
                          value,
                          label: labelOf(RISK_STATUS_LABELS, value),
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
                    <DetailRow label="Review due">
                      <DayDetail
                        label="Review due"
                        onSave={(value) => set({ review_due_at: value })}
                        value={current.review_due_at}
                      />
                    </DetailRow>
                    <DetailRow label="Source">
                      {current.source_kind === "pentest_finding" && current.source_id ? (
                        <span className="flex min-w-0 px-2 py-1">
                          <RecordLink
                            onOpen={() =>
                              void openRecord("pentest_finding", current.source_id ?? "")
                            }
                          >
                            {labelOf(RISK_SOURCE_LABELS, current.source_kind)}
                          </RecordLink>
                        </span>
                      ) : (
                        <span className="truncate px-2 py-1">
                          {labelOf(RISK_SOURCE_LABELS, current.source_kind)}
                        </span>
                      )}
                    </DetailRow>
                  </DetailList>
                </EntitySection>
                <EntitySection label="Description">
                  <ProseDetail
                    onSave={(value) => set({ description: value })}
                    placeholder="What could happen, and what it would cost…"
                    spec={RISK_FIELDS.description}
                    value={current.description}
                  />
                </EntitySection>
                <EntitySection label="Treatment note">
                  <ProseDetail
                    onSave={(value) => set({ treatment_note: value })}
                    placeholder="How you treat it…"
                    spec={RISK_FIELDS.treatment_note}
                    value={current.treatment_note}
                  />
                </EntitySection>
              </>
            ) : null,
          },
          {
            id: "controls",
            label: "Controls",
            count: myLinks.length,
            content: current ? (
              <SheetList
                actions={
                  <ControlPicker
                    controls={pickableControls(controls)}
                    label="Controls"
                    onChange={(ids) =>
                      saveControls.mutate({ workspaceId, riskId: current.id, controlIds: ids })
                    }
                    value={myLinks
                      .filter((link) => link.source === "member")
                      .map((link) => link.control_id)}
                  />
                }
                columns={riskControlColumns({ controlsById })}
                empty="It threatens no control yet."
                getRowId={(row) => row.control_id}
                label="Controls"
                onRowClick={(row) => void openRecord("control", row.control_id)}
                rows={myLinks}
                summary={counted(myLinks.length, "control")}
              />
            ) : null,
          },
          {
            id: "acceptances",
            label: "Acceptances",
            count: myAcceptances.length,
            content: current ? (
              <SheetList<RiskAcceptance>
                actions={
                  canAccept && current.status === "open" ? (
                    <EntityAction onClick={() => setAccepting(true)}>Accept</EntityAction>
                  ) : null
                }
                columns={acceptanceColumns({
                  memberOf,
                  now,
                  onRevoke: canAccept ? (id) => revoke.mutate({ workspaceId, id }) : null,
                })}
                empty="Not accepted."
                getRowId={(row) => row.id}
                label="Acceptances"
                rows={myAcceptances}
                summary={
                  accepted
                    ? `Accepted until ${shortDate(accepted.expires_at)}`
                    : counted(myAcceptances.length, "acceptance")
                }
              />
            ) : null,
          },
          {
            id: "agent",
            label: "Agent",
            onIntent: () => agent.warm(),
            content: current ? (
              <RecordAgentTab
                name={current.title}
                key={current.id}
                kind="risk"
                recordId={current.id}
                userId={userId}
                workspaceId={workspaceId}
              />
            ) : null,
          },
        ]}
      />
      {current && accepting ? (
        <AcceptDialog
          onClose={() => setAccepting(false)}
          risk={current}
          workspaceId={workspaceId}
        />
      ) : null}
    </>
  );
}

/** Accept a risk: a note, the residual scores and an expiry at most 365 days away. */
function AcceptDialog({
  risk,
  workspaceId,
  onClose,
}: {
  risk: Risk;
  workspaceId: string;
  onClose: () => void;
}) {
  const now = new Date(useMinuteClock());

  const accept = useMutation({
    ...acceptRiskMutation,
    onSuccess: () => {
      onClose();
      toast.success("Risk accepted");
    },
  });

  const form = useForm({
    defaultValues: {
      note: "",
      likelihood: risk.residual_likelihood === null ? "" : String(risk.residual_likelihood),
      impact: risk.residual_impact === null ? "" : String(risk.residual_impact),
      expires_on: "",
    },
    validationLogic: revalidateLogic({ mode: "blur", modeAfterSubmission: "change" }),
    onSubmit: async ({ value }) => {
      await accept
        .mutateAsync({
          workspaceId,
          riskId: risk.id,
          input: {
            note: value.note.trim() || null,
            residual_likelihood: Number(value.likelihood),
            residual_impact: Number(value.impact),
            expires_on: value.expires_on,
          },
        })
        .catch(() => undefined);
    },
  });

  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(submitting) => (
        <ConfirmDialog
          confirmLabel="Accept risk"
          description="Linked findings stop blocking their controls until the acceptance expires."
          error={accept.error?.message}
          form
          onConfirm={() => void form.handleSubmit()}
          onOpenChange={(open) => {
            if (!open) onClose();
          }}
          open
          pending={submitting}
          title={`Accept ${risk.title}?`}
        >
          <div className="flex flex-col gap-4">
            <form.Field name="note">
              {(field) => (
                <Field>
                  <FieldLabel htmlFor="accept-note">Note</FieldLabel>
                  <Textarea
                    id="accept-note"
                    onChange={(event) => field.handleChange(event.target.value)}
                    placeholder="Why the risk is acceptable for now."
                    value={field.state.value}
                  />
                </Field>
              )}
            </form.Field>
            <div className="@container/fields">
              <div className="grid grid-cols-1 gap-4 @min-[42rem]/fields:grid-cols-2">
                <form.Field
                  name="likelihood"
                  validators={{
                    onDynamic: ({ value }) => (value ? undefined : "Pick a likelihood"),
                  }}
                >
                  {(field) => (
                    <Field data-invalid={field.state.meta.errors.length > 0 || undefined}>
                      <FieldLabel>Residual likelihood</FieldLabel>
                      <ChoiceDetail
                        field
                        label="Residual likelihood"
                        onSave={(next) => field.handleChange(next ?? "")}
                        options={LEVELS}
                        value={field.state.value || null}
                      />
                    </Field>
                  )}
                </form.Field>
                <form.Field
                  name="impact"
                  validators={{ onDynamic: ({ value }) => (value ? undefined : "Pick an impact") }}
                >
                  {(field) => (
                    <Field data-invalid={field.state.meta.errors.length > 0 || undefined}>
                      <FieldLabel>Residual impact</FieldLabel>
                      <ChoiceDetail
                        field
                        label="Residual impact"
                        onSave={(next) => field.handleChange(next ?? "")}
                        options={IMPACTS}
                        value={field.state.value || null}
                      />
                    </Field>
                  )}
                </form.Field>
              </div>
            </div>
            <form.Field
              name="expires_on"
              validators={{
                onDynamic: ({ value }) => acceptanceDayError(value, now),
              }}
            >
              {(field) => (
                <DateField
                  description="At most 365 days from today."
                  field={field}
                  label="Expires"
                  placeholder="Pick a day"
                />
              )}
            </form.Field>
          </div>
        </ConfirmDialog>
      )}
    </form.Subscribe>
  );
}

/** The controls a risk threatens, with their state. */
function riskControlColumns({
  controlsById,
}: {
  readonly controlsById: ReadonlyMap<string, Control>;
}): readonly EntityTableColumn<RiskControl>[] {
  return [
    {
      id: "scf",
      header: "SCF id",
      width: "20%",
      cell: (row) => (
        <span className="font-mono text-xs tabular-nums">
          {controlsById.get(row.control_id)?.scf_id ?? ""}
        </span>
      ),
    },
    {
      id: "name",
      header: "Control",
      width: "46%",
      cell: (row) => (
        <span className="truncate">{controlsById.get(row.control_id)?.name ?? ""}</span>
      ),
    },
    {
      id: "state",
      header: "State",
      cell: (row) => (
        <ControlState state={controlsById.get(row.control_id)?.state ?? "incomplete"} />
      ),
    },
  ];
}

/** A risk's acceptances: who, the residual score, until when and their state. */
function acceptanceColumns({
  memberOf,
  now,
  onRevoke,
}: {
  readonly memberOf: (id: string | null) => Member | null;
  readonly now: Date;
  readonly onRevoke: ((id: string) => void) | null;
}): readonly EntityTableColumn<RiskAcceptance>[] {
  return [
    {
      id: "by",
      header: "Accepted by",
      width: "30%",
      cell: (row) => <MemberCell member={memberOf(row.accepted_by_id)} />,
    },
    {
      id: "residual",
      header: "Residual",
      cell: (row) => score(row.residual_likelihood, row.residual_impact),
    },
    { id: "until", header: "Until", cell: (row) => shortDate(row.expires_at) ?? "—" },
    {
      id: "state",
      header: "State",
      cell: (row) =>
        row.revoked_at ? (
          <Word muted>Revoked</Word>
        ) : new Date(row.expires_at) <= now ? (
          <Word muted>Expired</Word>
        ) : onRevoke ? (
          <button
            className="truncate outline-none pointer-fine:hover:underline focus-visible:underline"
            onClick={() => onRevoke(row.id)}
            type="button"
          >
            Revoke
          </button>
        ) : (
          <Word>Active</Word>
        ),
    },
  ];
}
