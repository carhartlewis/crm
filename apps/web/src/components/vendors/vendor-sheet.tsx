import { VENDOR_FIELDS } from "@comp/core/records";
import type { EntityTableColumn } from "@comp/ui/patterns/entity-sheet";
import {
  SCOPE_COVERS_SERVICE,
  VENDOR_CRITICALITIES,
  VENDOR_DOCUMENT_KINDS,
  VENDOR_REQUIREMENT_STATUSES,
  VENDOR_STATUSES,
} from "@comp/core/compliance";
import { scanCapability } from "@comp/integrations";
import { Field, FieldError, FieldLabel } from "@comp/ui/components/field";
import { Input } from "@comp/ui/components/input";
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
import { FileViewer, type ViewedFile } from "../files/file-viewer.tsx";
import {
  connectionStat,
  connectionsOfVendor,
  connectLabel,
  entryOf,
  showConnect,
  type Viewer,
} from "../../lib/compliance/connection-rules.ts";
import { monthYear, newestReport } from "../../lib/compliance/derive.ts";
import { linksBySource, showFindingsTab } from "../../lib/compliance/finding-rules.ts";
import { updateDocumentMutation } from "../../lib/compliance/vendor-connections.ts";
import { useMinuteClock } from "../../lib/minute-clock.ts";

import {
  CRITICALITY_LABELS,
  DOCUMENT_KIND_LABELS,
  labelOf,
  OPINION_LABELS,
  REQUIREMENT_STATUS_LABELS,
  RISK_STATUS_LABELS,
  SCOPE_COVERS_LABELS,
  VENDOR_STATUS_LABELS,
} from "../../lib/compliance/labels.ts";
import { riskScore } from "../../lib/compliance/risks.ts";
import type {
  Control,
  Risk,
  SourceControlLink,
  Vendor,
  VendorDocument,
  VendorRequirement,
} from "../../lib/compliance/rows.ts";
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
import { LinkPicker } from "../compliance/link-editor.tsx";
import {
  isManager,
  useConnections,
  useControls,
  useCustomConnectors,
  useEvidence,
  useEvidenceControls,
  useMembers,
  useRiskAcceptances,
  useRisks,
  useSourceControlLinks,
  useVendorDocuments,
  useVendorFindings,
  useVendorRequirements,
  useVendors,
  useVendorScans,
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
import { AddAccountAction, ConnectAction, ConnectionSection } from "./vendor-connection.tsx";
import { FindingsTab, useOpenFinding } from "./vendor-findings.tsx";

/** Data codes as people read them: "customer_data" is "Customer data". */
const dataLabel = (code: string) =>
  code.charAt(0).toUpperCase() + code.slice(1).replaceAll("_", " ");

/**
 * A vendor's sheet (`?sheet=vendor:<id>`), mounted once in the shell (spec 4.7): details and its
 * connections, its reports, the findings of its scans, the customer requirements its reports set,
 * the risks they raised and its agent. A vendor whose integration names a catalog entry shows
 * Connect; one with none (T3 Code) shows no Connect and works like any other vendor.
 */
export default function VendorSheet({
  userId,
  workspaceId,
}: {
  userId: string;
  workspaceId: string;
}) {
  const record = useRecordSheet("vendor");
  const [, setOpenFinding] = useOpenFinding();
  const { rows: vendors, loading } = useVendors(workspaceId);
  const { rows: documents } = useVendorDocuments(workspaceId);
  const { rows: requirements } = useVendorRequirements(workspaceId);
  const { rows: risks } = useRisks(workspaceId);
  const { rows: connections } = useConnections(workspaceId);
  const { rows: customConnectors } = useCustomConnectors(workspaceId);
  const { rows: scans } = useVendorScans(workspaceId);
  const { rows: findings } = useVendorFindings(workspaceId);
  const { rows: links } = useSourceControlLinks(workspaceId);
  const { rows: controls } = useControls(workspaceId);
  const { rows: evidence } = useEvidence(workspaceId);
  const { rows: evidenceControls } = useEvidenceControls(workspaceId);
  const { rows: acceptances } = useRiskAcceptances(workspaceId);
  const { members, memberOf, roleOf } = useMembers(workspaceId);
  const now = useMinuteClock();
  // Spec 12: only owners and admins archive and restore, and manage workspace connections.
  const manager = isManager(roleOf(userId));
  const canArchive = manager;
  const viewer: Viewer = { userId, manager };
  const openRecord = useOpenRecord();
  const current = vendors.find((row) => row.id === record.id);
  const { set } = useSave<Vendor>(vendorsCollection(workspaceId), current?.id ?? null);
  const [uploading, setUploading] = useState(false);
  const [viewing, setViewing] = useState<ViewedFile | null>(null);
  const agent = useRecordChat({ kind: "vendor", recordId: record.id ?? "", userId, workspaceId });

  const decide = useMutation({
    ...decideRequirementMutation,
    onError: (error) => toast.error(error.message),
  });

  const updateDocument = useMutation({
    ...updateDocumentMutation,
    onError: (error) => toast.error(error.message),
  });

  const myDocuments = current
    ? documents
        .filter((document) => document.vendor_id === current.id)
        .toSorted((a, b) => b.created_at.localeCompare(a.created_at))
    : [];

  const documentIds = new Set(myDocuments.map((document) => document.id));
  const myRequirements = current ? requirements.filter((row) => row.vendor_id === current.id) : [];

  const myFindings = current ? findings.filter((finding) => finding.vendor_id === current.id) : [];
  const findingIds = new Set(myFindings.map((finding) => finding.id));

  // Risks from its reports' exceptions and from its findings accepted as won't fix.
  const myRisks = risks.filter(
    (risk) =>
      risk.source_id !== null &&
      (documentIds.has(risk.source_id) || findingIds.has(risk.source_id)) &&
      !risk.archived_at,
  );

  const entry = current ? entryOf(current.integration, customConnectors) : undefined;
  const myConnections = current ? connectionsOfVendor(connections, current.id, userId) : [];
  const canScan = entry !== undefined && scanCapability(entry) !== undefined;
  const connectionLine = connectionStat(myConnections, now);
  const requirementLinks = linksBySource(links, "vendor_requirement");

  const findingsTab = showFindingsTab(canScan && myConnections.length > 0, myFindings.length);

  const report = current ? newestReport(documents, current.id) : undefined;
  const owner = memberOf(current?.owner_user_id);

  return (
    <>
      <EntitySheet
        header={
          current ? (
            <EntityHeader
              actions={
                <>
                  {entry && showConnect(entry, myConnections, viewer) ? (
                    <ConnectAction
                      entry={entry}
                      label={connectLabel(entry)}
                      vendorId={current.id}
                      workspaceId={workspaceId}
                    />
                  ) : null}
                  <EntityAction onClick={() => setUploading(true)}>Upload report</EntityAction>
                </>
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
        onClose={() => {
          void setOpenFinding(null);
          void record.close();
        }}
        onTabChange={(tab) => void record.setTab(tab)}
        open={record.isOpen}
        facts={
          current
            ? [
                {
                  kind: "status",
                  label: "Criticality",
                  value: labelOf(CRITICALITY_LABELS, current.criticality),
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
                {
                  kind: "property",
                  label: "Report",
                  value: report
                    ? `${labelOf(DOCUMENT_KIND_LABELS, report.kind)}${report.valid_until ? ` · to ${monthYear(report.valid_until)}` : ""}`
                    : "None",
                },
                {
                  kind: "due",
                  label: "Review due",
                  value: shortDate(current.review_due_at) ?? "—",
                },
                ...(connectionLine
                  ? [{ kind: "property" as const, label: "Connection", value: connectionLine }]
                  : []),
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
                {myConnections.map((connection) => (
                  <ConnectionSection
                    connection={connection}
                    entry={entry}
                    key={connection.id}
                    scans={scans}
                    vendorId={current.id}
                    viewer={viewer}
                    workspaceId={workspaceId}
                  />
                ))}
                {entry?.connect.kind === "aws-role" &&
                manager &&
                myConnections.some((connection) => connection.user_id === null) ? (
                  <div className="flex justify-end">
                    <AddAccountAction
                      entry={entry}
                      vendorId={current.id}
                      workspaceId={workspaceId}
                    />
                  </div>
                ) : null}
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
              </>
            ) : null,
          },
          {
            id: "documents",
            label: "Documents",
            count: myDocuments.length,
            content: current ? (
              <>
                <SheetList
                  actions={<EntityAction onClick={() => setUploading(true)}>Upload</EntityAction>}
                  columns={documentColumns({
                    onOpen: (row) =>
                      setViewing({
                        url: documentFileUrl(row.id),
                        title: labelOf(DOCUMENT_KIND_LABELS, row.kind),
                      }),
                    onScope: (id, value) =>
                      updateDocument.mutate({ workspaceId, id, scopeCoversService: value }),
                  })}
                  empty="No reports yet. Upload a SOC 2 or ISO 27001 report."
                  getRowId={(row) => row.id}
                  label="Documents"
                  rows={myDocuments}
                  summary={counted(myDocuments.length, "document")}
                />
                {/* Inside the vendor sheet, so the viewer nests over it and Escape closes only the viewer. */}
                {viewing ? <FileViewer file={viewing} onClose={() => setViewing(null)} /> : null}
              </>
            ) : null,
          },
          ...(findingsTab
            ? [
                {
                  id: "findings" as const,
                  label: "Findings",
                  count: myFindings.length,
                  content: current ? (
                    <FindingsTab
                      acceptances={acceptances}
                      controls={controls}
                      evidence={evidence}
                      evidenceControls={evidenceControls}
                      findings={findings}
                      links={links}
                      manager={manager}
                      scans={scans}
                      vendorId={current.id}
                      workspaceId={workspaceId}
                    />
                  ) : null,
                },
              ]
            : []),
          {
            id: "requirements",
            label: "Requirements",
            count: myRequirements.length,
            content: current ? (
              <SheetList<VendorRequirement>
                columns={requirementColumns({
                  onDecide: (id, status) => decide.mutate({ workspaceId, id, status }),
                  linksOf: (id) => requirementLinks.get(id) ?? [],
                  controls,
                  workspaceId,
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
                name={current.name}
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

/**
 * A vendor's reports: the period, opinion, exceptions and expiry read from each, and for an ISO
 * 27001 certificate whether its scope covers the service (a member's answer stays).
 */
function documentColumns({
  onOpen,
  onScope,
}: {
  readonly onOpen: (row: VendorDocument) => void;
  readonly onScope: (id: string, value: string) => void;
}): readonly EntityTableColumn<VendorDocument>[] {
  return [
    {
      id: "kind",
      header: "Report",
      width: "26%",
      cell: (row) => (
        <button
          className="max-w-full truncate text-left outline-none pointer-fine:hover:underline focus-visible:underline"
          onClick={() => onOpen(row)}
          type="button"
        >
          {labelOf(DOCUMENT_KIND_LABELS, row.kind)}
        </button>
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
    {
      id: "scope",
      header: "Scope",
      cell: (row) =>
        row.kind === "iso27001" ? (
          <ChoiceDetail
            label="Scope"
            onSave={(value) => value && onScope(row.id, value)}
            options={SCOPE_COVERS_SERVICE.map((value) => ({
              value,
              label: labelOf(SCOPE_COVERS_LABELS, value),
            }))}
            value={row.scope_covers_service}
          />
        ) : (
          "—"
        ),
    },
  ];
}

/**
 * The customer requirements a vendor's reports set, each with its linked control and its state:
 * met or not applicable. An unlinked requirement asks a member for a control.
 */
function requirementColumns({
  onDecide,
  linksOf,
  controls,
  workspaceId,
}: {
  readonly onDecide: (id: string, status: string) => void;
  readonly linksOf: (id: string) => readonly SourceControlLink[];
  readonly controls: readonly Control[];
  readonly workspaceId: string;
}): readonly EntityTableColumn<VendorRequirement>[] {
  return [
    {
      id: "text",
      header: "Requirement",
      width: "52%",
      cell: (row) => (
        <span className="truncate select-text" title={row.text}>
          {row.text}
        </span>
      ),
    },
    {
      id: "control",
      header: "Control",
      cell: (row) => (
        <LinkPicker
          controls={controls}
          links={linksOf(row.id)}
          sourceId={row.id}
          sourceKind="vendor_requirement"
          workspaceId={workspaceId}
        />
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
