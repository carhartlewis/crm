import type { DataTableColumn } from "@comp/ui/patterns/data-table/data-table";
import { createListSearchParams } from "@comp/ui/patterns/data-table/list-search-params";
import { DateCell, TextCell } from "@comp/ui/patterns/data-table/table-cells";
import {
  labelOf,
  optionsOf,
  RISK_SOURCE_LABELS,
  RISK_STATUS_LABELS,
  TREATMENT_LABELS,
} from "../../lib/compliance/labels.ts";
import { activeAcceptance, riskScore } from "../../lib/compliance/risks.ts";
import type { Risk } from "../../lib/compliance/rows.ts";
import {
  type Member,
  useMembers,
  useRiskAcceptances,
  useRisks,
} from "../compliance/use-compliance.ts";
import { MemberCell, Word } from "../compliance/visuals.tsx";
import { memberFacet, RecordTable, valueOptions } from "../records/record-table.tsx";
import { useMinuteClock } from "../../lib/minute-clock.ts";

type Facet = "status" | "treatment" | "category" | "source" | "owner";

const SEARCH_PARAMS = createListSearchParams<never, Facet>({
  defaultSort: "inherent",
  defaultDir: "desc",
  facetIds: ["status", "treatment", "category", "source", "owner"],
  facetDefaults: { status: ["open"] },
});

type Column =
  | "title"
  | "category"
  | "inherent"
  | "residual"
  | "treatment"
  | "status"
  | "owner"
  | "source"
  | "review"
  | "accepted";

const score = (value: number | null) => (value === null ? null : String(value));

const inherent = (risk: Risk) => riskScore(risk.inherent_likelihood, risk.inherent_impact);

const residual = (risk: Risk) => riskScore(risk.residual_likelihood, risk.residual_impact);

/** The list's columns; their cells read the joins built in render. */
function riskColumns({
  memberOf,
  acceptedUntil,
}: {
  readonly memberOf: (id: string | null) => Member | null;
  readonly acceptedUntil: (risk: Risk) => string | null;
}): DataTableColumn<Risk, Column>[] {
  return [
    {
      id: "title",
      kind: "title",
      header: "Title",
      sortable: true,
      hideable: false,
      cell: (row) => (
        <span className="block min-w-0 truncate font-medium select-text">{row.title}</span>
      ),
    },
    {
      id: "category",
      kind: "text",
      header: "Category",
      sortable: true,
      cell: (row) => <TextCell>{row.category}</TextCell>,
    },
    {
      id: "inherent",
      kind: "count",
      header: "Inherent",
      sortable: true,
      cell: (row) => <TextCell>{score(inherent(row))}</TextCell>,
    },
    {
      id: "residual",
      kind: "count",
      header: "Residual",
      sortable: true,
      cell: (row) => <TextCell>{score(residual(row))}</TextCell>,
    },
    {
      id: "treatment",
      kind: "status",
      header: "Treatment",
      sortable: true,
      cell: (row) => <Word>{labelOf(TREATMENT_LABELS, row.treatment)}</Word>,
    },
    {
      id: "status",
      kind: "status",
      header: "Status",
      sortable: true,
      cell: (row) => (
        <Word muted={row.status === "closed"}>{labelOf(RISK_STATUS_LABELS, row.status)}</Word>
      ),
    },
    {
      id: "owner",
      kind: "person",
      header: "Owner",
      sortable: true,
      cell: (row) => <MemberCell member={memberOf(row.owner_user_id)} />,
    },
    {
      id: "source",
      kind: "text",
      header: "Source",
      sortable: true,
      cell: (row) => <TextCell>{labelOf(RISK_SOURCE_LABELS, row.source_kind)}</TextCell>,
    },
    {
      id: "review",
      kind: "date",
      header: "Review due",
      sortable: true,
      cell: (row) => <DateCell value={row.review_due_at} />,
    },
    {
      id: "accepted",
      kind: "date",
      header: "Accepted until",
      sortable: true,
      cell: (row) => <DateCell value={acceptedUntil(row)} />,
    },
  ];
}

/** The risk register, synced locally. */
export function RisksTable({ workspaceId }: { userId: string; workspaceId: string }) {
  const { rows: risks, loading } = useRisks(workspaceId);
  const { rows: acceptances } = useRiskAcceptances(workspaceId);
  const { members, memberOf, nameOf } = useMembers(workspaceId);
  const now = new Date(useMinuteClock());

  const acceptedUntil = (risk: Risk) =>
    activeAcceptance(acceptances, risk.id, now)?.expires_at ?? null;

  const columns = riskColumns({ memberOf, acceptedUntil });

  return (
    <RecordTable
      blank={{ title: "No risks yet", description: "Press ⌥⇧R to add one." }}
      columns={columns}
      facetOf={{
        status: (row) => row.status,
        treatment: (row) => row.treatment,
        category: (row) => row.category ?? "",
        source: (row) => row.source_kind,
        owner: (row) => row.owner_user_id ?? "none",
      }}
      facets={[
        { id: "status", label: "Status", options: optionsOf(RISK_STATUS_LABELS) },
        { id: "treatment", label: "Treatment", options: optionsOf(TREATMENT_LABELS) },
        {
          id: "category",
          label: "Category",
          options: valueOptions(risks.map((row) => row.category)),
        },
        { id: "source", label: "Source", options: optionsOf(RISK_SOURCE_LABELS) },
        memberFacet("owner", "Owner", members),
      ]}
      haystack={(row) => `${row.title} ${row.description ?? ""} ${row.scf_risk_id ?? ""}`}
      kind="risk"
      label={(row) => row.title}
      loading={loading}
      noun={{ one: "risk", many: "risks" }}
      rows={risks.filter((row) => !row.archived_at)}
      searchParams={SEARCH_PARAMS}
      searchPlaceholder="Search risks…"
      sortValues={{
        title: (row) => row.title.toLowerCase(),
        category: (row) => row.category ?? "",
        inherent: (row) => String(inherent(row) ?? 0).padStart(2, "0"),
        residual: (row) => String(residual(row) ?? 0).padStart(2, "0"),
        treatment: (row) => row.treatment,
        status: (row) => row.status,
        owner: (row) => nameOf(row.owner_user_id) ?? "",
        source: (row) => row.source_kind,
        review: (row) => row.review_due_at ?? "9999",
        accepted: (row) => acceptedUntil(row) ?? "",
      }}
      tableId="risks"
    />
  );
}
