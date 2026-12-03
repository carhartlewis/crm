import { VENDOR_FIELDS } from "@comp/core/records";
import type { EntityTableColumn } from "@comp/ui/patterns/entity-sheet";
import {
  VENDOR_CRITICALITIES,
  VENDOR_DOCUMENT_KINDS,
  VENDOR_REQUIREMENT_STATUSES,
  VENDOR_STATUSES,
} from "@comp/core/compliance";
import { Field, FieldError, FieldLabel } from "@comp/ui/components/field";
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
import { monthYear, newestReport } from "../../lib/compliance/derive.ts";

import {
  CRITICALITY_LABELS,
  DOCUMENT_KIND_LABELS,
  labelOf,
  OPINION_LABELS,
  REQUIREMENT_STATUS_LABELS,
  RISK_STATUS_LABELS,
  VENDOR_STATUS_LABELS,
} from "../../lib/compliance/labels.ts";
import { riskScore } from "../../lib/compliance/risks.ts";
import type { Risk, Vendor, VendorDocument, VendorRequirement } from "../../lib/compliance/rows.ts";
import {
  decideRequirementMutation,
  documentFileUrl,
  uploadDocumentMutation,
  vendorsCollection,
} from "../../lib/compliance/vendors.ts";
import { useOpenRecord, useRecordSheet } from "../../lib/records.ts";
import {
  counted,
  DayDetail,
  MemberDetail,
  SheetList,
  shortDate,
  useSave,
} from "../compliance/sheet-parts.tsx";
import {
  isManager,
  useMembers,
  useRisks,
  useVendorDocuments,
  useVendorRequirements,
  useVendors,
} from "../compliance/use-compliance.ts";
import { MemberAvatar, VendorLogo, Word } from "../compliance/visuals.tsx";
import { RecordAgentTab, useRecordChat } from "../records/agent-tab.tsx";
import {
  CheckboxDetail,
  ChoiceDetail,
  DetailList,
  DetailRow,
  StaticDetail,
  TextDetail,
} from "../records/detail-fields.tsx";
import { dataCodes } from "./create-vendor-sheet.tsx";

/** Data codes as people read them: "customer_data" is "Customer data". */
const dataLabel = (code: string) =>
  code.charAt(0).toUpperCase() + code.slice(1).replaceAll("_", " ");

/**
 * A vendor's sheet (`?sheet=vendor:<id>`), mounted once in the shell (spec 4.7): details, its
 * reports, the customer requirements its reports set, the risks they raised and its agent.
 * Connect and findings come with vendor connections (phase 2).
 */
export default function VendorSheet({
  userId,
  workspaceId,
}: {
  userId: string;
  workspaceId: string;
}) {
  const record = useRecordSheet("vendor");
  const { rows: vendors, loading } = useVendors(workspaceId);
  const { rows: documents } = useVendorDocuments(workspaceId);
  const { rows: requirements } = useVendorRequirements(workspaceId);
  const { rows: risks } = useRisks(workspaceId);
  const { members, memberOf, roleOf } = useMembers(workspaceId);
  // Spec 12: only owners and admins archive and restore.
  const canArchive = isManager(roleOf(userId));
  const openRecord = useOpenRecord();
  const current = vendors.find((row) => row.id === record.id);
  const { set } = useSave<Vendor>(vendorsCollection(workspaceId), current?.id ?? null);
  const [uploading, setUploading] = useState(false);
  const agent = useRecordChat({ kind: "vendor", recordId: record.id ?? "", userId, workspaceId });

  const decide = useMutation({
    ...decideRequirementMutation,
    onError: (error) => toast.error(error.message),
  });

  const myDocuments = current
    ? documents
        .filter((document) => document.vendor_id === current.id)
        .toSorted((a, b) => b.created_at.localeCompare(a.created_at))
    : [];

  const documentIds = new Set(myDocuments.map((document) => document.id));
  const myRequirements = current ? requirements.filter((row) => row.vendor_id === current.id) : [];

  const myRisks = risks.filter(
    (risk) => risk.source_id !== null && documentIds.has(risk.source_id) && !risk.archived_at,
  );

  const report = current ? newestReport(documents, current.id) : undefined;
  const owner = memberOf(current?.owner_user_id);

  return (
    <>
      <EntitySheet
        header={
          current ? (
            <EntityHeader
              actions={
                <EntityAction onClick={() => setUploading(true)}>Upload report</EntityAction>
              }
              leading={<VendorLogo size="lg" vendor={current} />}
              menu={
                canArchive
                  ? [
                      current.status === "archived"
                        ? {
                            id: "restore",
                            label: "Restore",
                            onSelect: () => set({ status: "in_review" }),
                          }
                        : {
                            id: "archive",
                            label: "Archive",
                            onSelect: () => set({ status: "archived" }),
                          },
                    ]
                  : []
              }
              status={labelOf(VENDOR_STATUS_LABELS, current.status)}
              title={current.name}
            />
          ) : null
        }
        label="Vendor"
        loading={record.isOpen && !current && loading}
        onClose={() => void record.close()}
        onTabChange={(tab) => void record.setTab(tab)}
        open={record.isOpen}
        stats={
          current ? (
            <EntityStats
              stats={[
                { label: "Criticality", value: labelOf(CRITICALITY_LABELS, current.criticality) },
                {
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
                {
                  label: "Report",
                  value: report
                    ? `${labelOf(DOCUMENT_KIND_LABELS, report.kind)}${report.valid_until ? ` · to ${monthYear(report.valid_until)}` : ""}`
                    : "None",
                },
                { label: "Review due", value: shortDate(current.review_due_at) ?? "—" },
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
                      spec={VENDOR_FIELDS.name}
                      value={current.name}
                    />
                  </DetailRow>
                  <DetailRow label="Website">
                    <TextDetail
                      onSave={(value) => set({ domain: value })}
                      spec={VENDOR_FIELDS.domain}
                      value={current.domain}
                    />
                  </DetailRow>
                  <DetailRow label="Criticality">
                    <ChoiceDetail
                      label="Criticality"
                      onSave={(value) => value && set({ criticality: value })}
                      options={VENDOR_CRITICALITIES.map((value) => ({
                        value,
                        label: labelOf(CRITICALITY_LABELS, value),
                      }))}
                      value={current.criticality}
                    />
                  </DetailRow>
                  <DetailRow label="Status">
                    <ChoiceDetail
                      label="Status"
                      onSave={(value) => value && set({ status: value })}
                      options={VENDOR_STATUSES.map((value) => ({
                        value,
                        label: labelOf(VENDOR_STATUS_LABELS, value),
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
                  <DetailRow label="Data shared">
                    <TextDetail
                      display={current.data_shared.map(dataLabel).join(", ")}
                      normalize={(input) => ({
                        ok: true,
                        value: dataCodes(input).join(",") || null,
                      })}
                      onSave={(value) => set({ data_shared: value ? value.split(",") : [] })}
                      spec={{ column: "data_shared", label: "Data shared", kind: "text" }}
                      value={current.data_shared.map(dataLabel).join(", ") || null}
                    />
                  </DetailRow>
                  <DetailRow label="Subprocessor">
                    <CheckboxDetail
                      label="Subprocessor"
                      onSave={(value) => set({ is_subprocessor: value })}
                      value={current.is_subprocessor}
                    />
                  </DetailRow>
                  <DetailRow label="Inherent risk">
                    <StaticDetail>
                      {current.inherent_score === null ? null : String(current.inherent_score)}
                    </StaticDetail>
                  </DetailRow>
                  <DetailRow label="Residual risk">
                    <StaticDetail>
                      {current.residual_score === null ? null : String(current.residual_score)}
                    </StaticDetail>
                  </DetailRow>
                </DetailList>
              </EntitySection>
            ) : null,
          },
          {
            id: "documents",
            label: "Documents",
            count: myDocuments.length,
            content: current ? (
              <SheetList
                actions={<EntityAction onClick={() => setUploading(true)}>Upload</EntityAction>}
                columns={documentColumns()}
                empty="No reports yet. Upload a SOC 2 or ISO 27001 report."
                getRowId={(row) => row.id}
                label="Documents"
                rows={myDocuments}
                summary={counted(myDocuments.length, "document")}
              />
            ) : null,
          },
          {
            id: "requirements",
            label: "Requirements",
            count: myRequirements.length,
            content: current ? (
              <SheetList<VendorRequirement>
                columns={requirementColumns({
                  onDecide: (id, status) => decide.mutate({ workspaceId, id, status }),
                })}
                empty="Customer requirements from this vendor's reports show here."
                getRowId={(row) => row.id}
                label="Requirements"
                rows={myRequirements}
                summary={counted(myRequirements.length, "requirement")}
              />
            ) : null,
          },
          {
            id: "risks",
            label: "Risks",
            count: myRisks.length,
            content: current ? (
              <SheetList
                columns={vendorRiskColumns()}
                empty="No risks from this vendor."
                getRowId={(row) => row.id}
                label="Risks"
                onRowClick={(row) => void openRecord("risk", row.id)}
                rows={myRisks}
                summary={counted(myRisks.length, "risk")}
              />
            ) : null,
          },
          {
            id: "agent",
            label: "Agent",
            onIntent: () => agent.warm(),
            content: current ? (
              <RecordAgentTab
                key={current.id}
                kind="vendor"
                recordId={current.id}
                userId={userId}
                workspaceId={workspaceId}
              />
            ) : null,
          },
        ]}
      />
      {current && uploading ? (
        <UploadDialog
          onClose={() => setUploading(false)}
          vendorId={current.id}
          workspaceId={workspaceId}
        />
      ) : null}
    </>
  );
}

interface ReportValues {
  readonly kind: string;
  readonly file: File | null;
}

const NEW_REPORT: ReportValues = { kind: "soc2_type2", file: null };

/** Uploads one report, its kind and its file, and keeps it on the vendor. */
function UploadDialog({
  vendorId,
  workspaceId,
  onClose,
}: {
  vendorId: string;
  workspaceId: string;
  onClose: () => void;
}) {
  const upload = useMutation({
    ...uploadDocumentMutation,
    onSuccess: () => {
      onClose();
      toast.success("Report uploaded");
    },
  });

  const form = useForm({
    defaultValues: NEW_REPORT,
    validationLogic: revalidateLogic({ mode: "submit", modeAfterSubmission: "change" }),
    onSubmit: async ({ value }) => {
      if (!value.file) return;

      await upload
        .mutateAsync({ workspaceId, vendorId, kind: value.kind, file: value.file })
        .catch(() => undefined);
    },
  });

  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(submitting) => (
        <ConfirmDialog
          confirmLabel="Upload report"
          description="A PDF or image of the vendor's report. It is kept with the vendor."
          error={upload.error?.message}
          form
          onConfirm={() => void form.handleSubmit()}
          onOpenChange={(open) => {
            if (!open) onClose();
          }}
          open
          pending={submitting}
          title="Upload a report"
        >
          <div className="flex flex-col gap-4">
            <form.Field name="kind">
              {(field) => (
                <Field>
                  <FieldLabel>Kind</FieldLabel>
                  <ChoiceDetail
                    field
                    label="Kind"
                    onSave={(next) => field.handleChange(next ?? "other")}
                    options={VENDOR_DOCUMENT_KINDS.map((value) => ({
                      value,
                      label: labelOf(DOCUMENT_KIND_LABELS, value),
                    }))}
                    value={field.state.value}
                  />
                </Field>
              )}
            </form.Field>
            <form.Field
              name="file"
              validators={{
                onDynamic: ({ value }) => (value ? undefined : "Choose the report's file"),
              }}
            >
              {(field) => (
                <Field data-invalid={field.state.meta.errors.length > 0 || undefined}>
                  <FieldLabel htmlFor="report-file">File</FieldLabel>
                  <Input
                    accept="application/pdf,image/png,image/jpeg"
                    id="report-file"
                    onChange={(event) => field.handleChange(event.target.files?.[0] ?? null)}
                    type="file"
                  />
                  {field.state.meta.errors.length > 0 ? (
                    <FieldError>{String(field.state.meta.errors[0])}</FieldError>
                  ) : null}
                </Field>
              )}
            </form.Field>
          </div>
        </ConfirmDialog>
      )}
    </form.Subscribe>
  );
}

/** A vendor's reports: period, opinion, exceptions and expiry. */
function documentColumns(): readonly EntityTableColumn<VendorDocument>[] {
  return [
    {
      id: "kind",
      header: "Report",
      width: "26%",
      cell: (row) => (
        <a
          className="truncate pointer-fine:hover:underline"
          href={documentFileUrl(row.id)}
          rel="noreferrer"
          target="_blank"
        >
          {labelOf(DOCUMENT_KIND_LABELS, row.kind)}
        </a>
      ),
    },
    {
      id: "period",
      header: "Period",
      cell: (row) =>
        row.period_start && row.period_end
          ? `${shortDate(row.period_start)} to ${shortDate(row.period_end)}`
          : "—",
    },
    {
      id: "opinion",
      header: "Opinion",
      cell: (row) => labelOf(OPINION_LABELS, row.opinion) ?? "—",
    },
    {
      id: "exceptions",
      header: "Exceptions",
      align: "end",
      cell: (row) => (row.exception_count === null ? "—" : String(row.exception_count)),
    },
    {
      id: "expiry",
      header: "Valid to",
      cell: (row) =>
        row.status === "analyzed" ? (
          (shortDate(row.valid_until) ?? "—")
        ) : (
          <Word muted>{row.status === "failed" ? "Couldn't read" : "Reading"}</Word>
        ),
    },
  ];
}

/** The customer requirements a vendor's reports set, each with its state. */
function requirementColumns({
  onDecide,
}: {
  readonly onDecide: (id: string, status: string) => void;
}): readonly EntityTableColumn<VendorRequirement>[] {
  return [
    {
      id: "text",
      header: "Requirement",
      width: "70%",
      cell: (row) => (
        <span className="truncate select-text" title={row.text}>
          {row.text}
        </span>
      ),
    },
    {
      id: "status",
      header: "State",
      cell: (row) => (
        <ChoiceDetail
          label="State"
          onSave={(value) => value && onDecide(row.id, value)}
          options={VENDOR_REQUIREMENT_STATUSES.map((value) => ({
            value,
            label: labelOf(REQUIREMENT_STATUS_LABELS, value),
          }))}
          value={row.status}
        />
      ),
    },
  ];
}

/** The risks a vendor's reports raised. */
function vendorRiskColumns(): readonly EntityTableColumn<Risk>[] {
  return [
    {
      id: "title",
      header: "Risk",
      width: "54%",
      cell: (row) => <span className="truncate">{row.title}</span>,
    },
    {
      id: "score",
      header: "Residual",
      align: "end",
      cell: (row) => String(riskScore(row.residual_likelihood, row.residual_impact) ?? "—"),
    },
    { id: "status", header: "Status", cell: (row) => labelOf(RISK_STATUS_LABELS, row.status) },
  ];
}
