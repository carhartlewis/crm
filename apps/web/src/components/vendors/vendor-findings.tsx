import { Button } from "@comp/ui/components/button";
import { preloadable } from "@comp/ui/lib/preloadable";
import { DataTable, type DataTableColumn } from "@comp/ui/patterns/data-table/data-table";
import { createListSearchParams } from "@comp/ui/patterns/data-table/list-search-params";
import { DateCell } from "@comp/ui/patterns/data-table/table-cells";
import { useListTable } from "@comp/ui/patterns/data-table/use-list-table";
import { EntitySection } from "@comp/ui/patterns/entity-sheet";
import { useMutation } from "@tanstack/react-query";
import { parseAsString, useQueryState } from "nuqs";
import { useState } from "react";
import { toast } from "sonner";
import {
  activeLinks,
  DIRECT_FINDING_STATUSES,
  type FindingFacet,
  findingFacets,
  findingFixBy,
  findingHistory,
  findingRank,
  isOpenFinding,
  linksBySource,
  wontFixNeedsAcceptance,
} from "../../lib/compliance/finding-rules.ts";
import {
  FINDING_STATUS_LABELS,
  labelOf,
  optionsOf,
  SEVERITY_LABELS,
} from "../../lib/compliance/labels.ts";
import type {
  Control,
  Evidence,
  EvidenceControl,
  RiskAcceptance,
  SourceControlLink,
  VendorFinding,
  VendorScan,
} from "../../lib/compliance/rows.ts";
import { setFindingStatusMutation } from "../../lib/compliance/vendor-connections.ts";
import { useMinuteClock } from "../../lib/minute-clock.ts";
import { useOpenRecord } from "../../lib/records.ts";
import { LinkEditor } from "../compliance/link-editor.tsx";
import { shortDate } from "../compliance/sheet-parts.tsx";
import { DueDate, RecordLink, Word } from "../compliance/visuals.tsx";
import { ChoiceDetail, DetailList, DetailRow, StaticDetail } from "../records/detail-fields.tsx";

const WontFixDialog = preloadable(() => import("./wont-fix-dialog.tsx"));

/**
 * When a finding's acceptance stops holding: its latest acceptance's revoke, else its expiry.
 * Null when the finding has no risk or no acceptance.
 */
function acceptanceEnd(acceptances: readonly RiskAcceptance[], riskId: string | null) {
  if (!riskId) return null;

  const latest = acceptances
    .filter((acceptance) => acceptance.risk_id === riskId)
    .toSorted((left, right) => right.created_at.localeCompare(left.created_at))[0];

  return latest ? (latest.revoked_at ?? latest.expires_at) : null;
}

/** A finding's status as a word: suppressed findings say so, muted. */
function FindingStatus({ finding }: { finding: VendorFinding }) {
  if (finding.suppressed) return <Word muted>Suppressed</Word>;

  return (
    <Word muted={!isOpenFinding(finding)}>{labelOf(FINDING_STATUS_LABELS, finding.status)}</Word>
  );
}

/** The findings table's search, sort, facets and page, scoped so they never meet the page's. */
const FINDING_PARAMS = createListSearchParams<never, FindingFacet>({
  scope: "finding",
  defaultSort: "severity",
  defaultDir: "asc",
  facetIds: ["severity", "status", "control"],
});

/** The open finding's panel, in the URL so it can be linked and Back closes it. */
const openFindingParser = parseAsString.withOptions({ history: "push" });

/** The finding whose panel is open on the vendor sheet; null closes it. */
export const useOpenFinding = () => useQueryState("finding", openFindingParser);

/**
 * A vendor's findings tab (spec 4.7): a table of the synced findings of its scans with Severity,
 * Check, Resource, Status, First found, Fix by and Control, and the facets Severity, Status and
 * Control. A row opens its panel: the check, the resource, its history, its control links and
 * Will not fix.
 */
export function FindingsTab({
  vendorId,
  workspaceId,
  manager,
  findings,
  links,
  scans,
  controls,
  evidence,
  evidenceControls,
  acceptances,
}: {
  vendorId: string;
  workspaceId: string;
  manager: boolean;
  findings: readonly VendorFinding[];
  links: readonly SourceControlLink[];
  scans: readonly VendorScan[];
  controls: readonly Control[];
  evidence: readonly Evidence[];
  evidenceControls: readonly EvidenceControl[];
  acceptances: readonly RiskAcceptance[];
}) {
  const now = new Date(useMinuteClock());
  const [selected, setSelected] = useOpenFinding();

  const bySource = linksBySource(links, "vendor_finding");
  const linksOf = (id: string) => bySource.get(id) ?? [];
  const mine = findings.filter((finding) => finding.vendor_id === vendorId);
  const chosen = mine.find((finding) => finding.id === selected);

  const linkedControls = [
    ...new Set(mine.flatMap((finding) => linksOf(finding.id).map((link) => link.scf_control_id))),
  ].toSorted();

  const fixBy = (finding: VendorFinding) =>
    findingFixBy(finding, acceptanceEnd(acceptances, finding.risk_id), now);

  const list = useListTable({
    tableId: "vendor-findings",
    searchParams: FINDING_PARAMS,
    rows: mine,
    loading: false,
    getRowId: (finding) => finding.id,
    haystack: (finding) =>
      [finding.check_title, finding.check_id, finding.resource_id, finding.region].join(" "),
    sortValues: {
      severity: findingRank,
      check: (finding) => finding.check_title.toLowerCase(),
      resource: (finding) => finding.resource_id,
      status: (finding) => finding.status,
      found: (finding) => finding.first_found_at,
      "fix-by": (finding) => fixBy(finding) ?? "9999",
      control: (finding) => linksOf(finding.id)[0]?.scf_control_id ?? "~",
    },
    facetOf: findingFacets(linksOf),
    tieBreak: (left, right) => right.first_found_at.localeCompare(left.first_found_at),
    noun: "findings",
    searchPlaceholder: "Search findings",
    blank: {
      title: "No findings yet",
      description: "They show here after the first scan.",
    },
    filtered: "No finding matches these filters.",
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {chosen ? (
        <FindingPanel
          acceptanceEnd={acceptanceEnd(acceptances, chosen.risk_id)}
          controls={controls}
          evidence={evidence}
          evidenceControls={evidenceControls}
          finding={chosen}
          links={activeLinks(links, "vendor_finding", chosen.id)}
          manager={manager}
          onClose={() => void setSelected(null)}
          scans={scans}
          workspaceId={workspaceId}
        />
      ) : null}
      <DataTable
        {...list.tableProps}
        activeRowId={chosen?.id ?? null}
        columns={findingColumns({ fixBy, linksOf })}
        facets={[
          { id: "severity", label: "Severity", options: optionsOf(SEVERITY_LABELS) },
          { id: "status", label: "Status", options: optionsOf(FINDING_STATUS_LABELS) },
          {
            id: "control",
            label: "Control",
            options: linkedControls.map((value) => ({ value, label: value })),
          },
        ]}
        onRowClick={(row) => void setSelected(row.id)}
      />
    </div>
  );
}

/** One finding: the check and resource, its status and history, its links and Will not fix. */
function FindingPanel({
  finding,
  links,
  scans,
  controls,
  evidence,
  evidenceControls,
  acceptanceEnd: ends,
  manager,
  workspaceId,
  onClose,
}: {
  finding: VendorFinding;
  links: readonly SourceControlLink[];
  scans: readonly VendorScan[];
  controls: readonly Control[];
  evidence: readonly Evidence[];
  evidenceControls: readonly EvidenceControl[];
  acceptanceEnd: string | null;
  manager: boolean;
  workspaceId: string;
  onClose: () => void;
}) {
  const now = new Date(useMinuteClock());
  const openRecord = useOpenRecord();
  const [accepting, setAccepting] = useState(false);

  const setStatus = useMutation({
    ...setFindingStatusMutation,
    onError: (error) => toast.error(error.message),
  });

  const wontFix = () => {
    if (wontFixNeedsAcceptance(finding.severity)) {
      setAccepting(true);

      return;
    }

    setStatus.mutate({ workspaceId, findingId: finding.id, status: "wont_fix" });
  };

  // Will not fix is for owners and admins (spec 4.7); high and critical need the acceptance.
  const showWontFix = manager && finding.status !== "wont_fix" && !finding.suppressed;

  return (
    <EntitySection
      action={
        <div className="flex items-center gap-1">
          {showWontFix ? (
            <Button
              loading={setStatus.isPending && setStatus.variables.status === "wont_fix"}
              onClick={wontFix}
              onFocus={() => void WontFixDialog.preload()}
              onPointerEnter={() => void WontFixDialog.preload()}
              size="sm"
              variant="ghost"
            >
              Will not fix
            </Button>
          ) : null}
          <Button onClick={onClose} size="sm" variant="ghost">
            Close
          </Button>
        </div>
      }
      label={`${labelOf(SEVERITY_LABELS, finding.severity)} · ${finding.check_title}`}
    >
      <DetailList columns={2}>
        <DetailRow label="Check">
          <StaticDetail>
            <span className="font-mono text-xs select-text">{finding.check_id}</span>
          </StaticDetail>
        </DetailRow>
        <DetailRow label="Resource">
          <StaticDetail>
            <span className="truncate select-text" title={finding.resource_id}>
              {[finding.resource_kind, finding.resource_id].filter(Boolean).join(" · ")}
            </span>
          </StaticDetail>
        </DetailRow>
        <DetailRow label="Account">
          <StaticDetail>
            <span className="select-text">
              {[finding.account_key, finding.region].filter(Boolean).join(" · ") || null}
            </span>
          </StaticDetail>
        </DetailRow>
        <DetailRow label="Status">
          {finding.status === "wont_fix" || finding.suppressed ? (
            <StaticDetail>
              {finding.suppressed ? "Suppressed" : labelOf(FINDING_STATUS_LABELS, finding.status)}
            </StaticDetail>
          ) : (
            <ChoiceDetail
              label="Status"
              onSave={(value) =>
                value &&
                value !== finding.status &&
                setStatus.mutate({ workspaceId, findingId: finding.id, status: value })
              }
              options={DIRECT_FINDING_STATUSES.map((value) => ({
                value,
                label: labelOf(FINDING_STATUS_LABELS, value),
              }))}
              value={finding.status}
            />
          )}
        </DetailRow>
        <DetailRow label="Fix by">
          <DueDate value={findingFixBy(finding, ends, now)} />
        </DetailRow>
        <DetailRow label="Risk">
          {finding.risk_id ? (
            <RecordLink onOpen={() => void openRecord("risk", finding.risk_id ?? "")}>
              {ends ? `Accepted until ${shortDate(ends)}` : "Open the risk"}
            </RecordLink>
          ) : (
            <StaticDetail>{null}</StaticDetail>
          )}
        </DetailRow>
      </DetailList>
      <div className="flex flex-col gap-1">
        <p className="font-medium">History</p>
        <ol className="flex flex-col gap-0.5">
          {findingHistory(finding, scans).map((entry) => (
            <li className="flex min-w-0 gap-3" key={`${entry.at}:${entry.text}`}>
              <span className="w-28 shrink-0 text-muted-foreground tabular-nums">
                {shortDate(entry.at)}
              </span>
              <span className="truncate">{entry.text}</span>
            </li>
          ))}
        </ol>
      </div>
      <div className="flex flex-col gap-1">
        <p className="font-medium">Controls</p>
        <LinkEditor
          controls={controls}
          evidence={evidence}
          evidenceControls={evidenceControls}
          links={links}
          sourceId={finding.id}
          sourceKind="vendor_finding"
          workspaceId={workspaceId}
        />
      </div>
      {accepting ? (
        <WontFixDialog
          finding={finding}
          onClose={() => setAccepting(false)}
          workspaceId={workspaceId}
        />
      ) : null}
    </EntitySection>
  );
}

type FindingColumn = "severity" | "check" | "resource" | "status" | "found" | "fix-by" | "control";

/** The findings table: Severity, Check, Resource, Status, First found, Fix by, Control. */
function findingColumns({
  fixBy,
  linksOf,
}: {
  readonly fixBy: (finding: VendorFinding) => string | null;
  readonly linksOf: (id: string) => readonly SourceControlLink[];
}): DataTableColumn<VendorFinding, FindingColumn>[] {
  return [
    {
      id: "severity",
      kind: "status",
      header: "Severity",
      sortable: true,
      cell: (row) => (
        <Word muted={!isOpenFinding(row)}>{labelOf(SEVERITY_LABELS, row.severity)}</Word>
      ),
    },
    {
      id: "check",
      kind: "title",
      header: "Check",
      sortable: true,
      hideable: false,
      cell: (row) => (
        <span className="block min-w-0 truncate select-text" title={row.check_id}>
          {row.check_title}
        </span>
      ),
    },
    {
      id: "resource",
      kind: "text",
      header: "Resource",
      sortable: true,
      cell: (row) => (
        <span
          className="block min-w-0 truncate font-mono text-xs select-text"
          title={row.resource_id}
        >
          {row.resource_id}
        </span>
      ),
    },
    {
      id: "status",
      kind: "status",
      header: "Status",
      sortable: true,
      cell: (row) => <FindingStatus finding={row} />,
    },
    {
      id: "found",
      kind: "date",
      header: "First found",
      sortable: true,
      cell: (row) => <DateCell value={row.first_found_at} />,
    },
    {
      id: "fix-by",
      kind: "date",
      header: "Fix by",
      sortable: true,
      cell: (row) => <DueDate value={fixBy(row)} />,
    },
    {
      id: "control",
      kind: "short",
      header: "Control",
      sortable: true,
      cell: (row) => {
        const ids = linksOf(row.id).map((link) => link.scf_control_id);

        return (
          <span className="block min-w-0 truncate font-mono text-xs tabular-nums">
            {ids.length === 0 ? "—" : ids.length === 1 ? ids[0] : `${ids[0]} +${ids.length - 1}`}
          </span>
        );
      },
    },
  ];
}
