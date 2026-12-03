import type { DataTableColumn } from "@comp/ui/patterns/data-table/data-table";
import { createListSearchParams } from "@comp/ui/patterns/data-table/list-search-params";
import { DateCell, TextCell } from "@comp/ui/patterns/data-table/table-cells";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  VENDOR_CONNECTION_LABELS,
  type VendorConnectionState,
  vendorConnectionState,
} from "../../lib/compliance/connection-rules.ts";
import { monthYear, newestReport, reportState } from "../../lib/compliance/derive.ts";
import { openFindingCounts } from "../../lib/compliance/finding-rules.ts";
import {
  CRITICALITY_LABELS,
  DOCUMENT_KIND_LABELS,
  labelOf,
  optionsOf,
  VENDOR_STATUS_LABELS,
} from "../../lib/compliance/labels.ts";
import type { Vendor, VendorDocument } from "../../lib/compliance/rows.ts";
import { vendorsCollection } from "../../lib/compliance/vendors.ts";
import {
  isManager,
  type Member,
  useConnections,
  useMembers,
  useVendorDocuments,
  useVendorFindings,
  useVendors,
} from "../compliance/use-compliance.ts";
import { MemberCell, NameWithMark, VendorLogo, Word } from "../compliance/visuals.tsx";
import { RecordTable } from "../records/record-table.tsx";
import { useMinuteClock } from "../../lib/minute-clock.ts";

type Facet = "status" | "criticality" | "report" | "connection" | "subprocessor";

const SEARCH_PARAMS = createListSearchParams<never, Facet>({
  defaultSort: "name",
  defaultDir: "asc",
  facetIds: ["status", "criticality", "report", "connection", "subprocessor"],
  facetDefaults: { status: ["in_review", "approved", "active"] },
});

type Column =
  | "name"
  | "criticality"
  | "status"
  | "owner"
  | "review"
  | "report"
  | "connection"
  | "findings"
  | "subprocessor";

const REPORT_STATES = [
  { value: "current", label: "Current" },
  { value: "expiring", label: "Expiring" },
  { value: "expired", label: "Expired" },
  { value: "none", label: "None" },
];

const CRITICALITY_ORDER = ["critical", "high", "medium", "low"];

/** The list's columns; their cells read the joins built in render. */
function vendorColumns({
  memberOf,
  report,
  connectionOf,
  openFindings,
}: {
  readonly memberOf: (id: string | null) => Member | null;
  readonly report: (vendor: Vendor) => VendorDocument | undefined;
  /** Null when the vendor has no integration. */
  readonly connectionOf: (vendor: Vendor) => VendorConnectionState | null;
  readonly openFindings: (vendor: Vendor) => number;
}): DataTableColumn<Vendor, Column>[] {
  return [
    {
      id: "name",
      kind: "title",
      header: "Name",
      sortable: true,
      hideable: false,
      cell: (row) => <NameWithMark mark={<VendorLogo vendor={row} />} name={row.name} strong />,
    },
    {
      id: "criticality",
      kind: "status",
      header: "Criticality",
      sortable: true,
      cell: (row) => <Word>{labelOf(CRITICALITY_LABELS, row.criticality)}</Word>,
    },
    {
      id: "status",
      kind: "status",
      header: "Status",
      sortable: true,
      cell: (row) => (
        <Word muted={row.status === "archived"}>{labelOf(VENDOR_STATUS_LABELS, row.status)}</Word>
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
      id: "review",
      kind: "date",
      header: "Review due",
      sortable: true,
      cell: (row) => <DateCell value={row.review_due_at} />,
    },
    {
      id: "report",
      kind: "text",
      header: "Report",
      sortable: true,
      cell: (row) => {
        const newest = report(row);

        return (
          <TextCell>
            {newest
              ? [
                  labelOf(DOCUMENT_KIND_LABELS, newest.kind),
                  newest.valid_until ? `valid to ${monthYear(newest.valid_until)}` : null,
                ]
                  .filter(Boolean)
                  .join(", ")
              : null}
          </TextCell>
        );
      },
    },
    {
      id: "connection",
      kind: "status",
      header: "Connection",
      cell: (row) => {
        const state = connectionOf(row);

        return (
          <Word muted={state === "paused" || state === "not_connected"}>
            {state ? VENDOR_CONNECTION_LABELS[state] : null}
          </Word>
        );
      },
    },
    {
      id: "findings",
      kind: "count",
      header: "Open findings",
      sortable: true,
      cell: (row) => (
        <TextCell>{openFindings(row) > 0 ? String(openFindings(row)) : null}</TextCell>
      ),
    },
    {
      id: "subprocessor",
      kind: "short",
      header: "Subprocessor",
      sortable: true,
      cell: (row) => <TextCell>{row.is_subprocessor ? "Yes" : null}</TextCell>,
    },
  ];
}

/** Every vendor the workspace relies on, synced locally. */
export function VendorsTable({ userId, workspaceId }: { userId: string; workspaceId: string }) {
  const collection = vendorsCollection(workspaceId);
  const { rows: vendors, loading } = useVendors(workspaceId);
  const { rows: documents } = useVendorDocuments(workspaceId);
  const { rows: connections } = useConnections(workspaceId);
  const { rows: findings } = useVendorFindings(workspaceId);
  const { memberOf, nameOf, roleOf } = useMembers(workspaceId);
  // Spec 12: only owners and admins archive and restore.
  const canArchive = isManager(roleOf(userId));
  const now = new Date(useMinuteClock());

  const report = (vendor: Vendor) => newestReport(documents, vendor.id);
  const findingCounts = openFindingCounts(findings);
  const openFindings = (vendor: Vendor) => findingCounts.get(vendor.id) ?? 0;

  // The list shows the workspace's connections: a member's personal ones are theirs alone.
  const connectionOf = (vendor: Vendor) =>
    vendorConnectionState(
      vendor.integration,
      connections.filter(
        (connection) => connection.vendor_id === vendor.id && connection.user_id === null,
      ),
    );

  const update = useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: Partial<Vendor> }) => {
      await collection
        .update(id, (draft) => {
          Object.assign(draft, patch);
        })
        .when("settled");
    },
    onError: (error) => toast.error(error.message),
  });

  const columns = vendorColumns({ memberOf, report, connectionOf, openFindings });

  return (
    <RecordTable
      blank={{ title: "No vendors yet", description: "Press ⌥⇧V to add one." }}
      columns={columns}
      facetOf={{
        status: (row) => row.status,
        criticality: (row) => row.criticality,
        report: (row) => reportState(report(row), now),
        connection: (row) => connectionOf(row) ?? "none",
        subprocessor: (row) => (row.is_subprocessor ? "yes" : "no"),
      }}
      facets={[
        { id: "status", label: "Status", options: optionsOf(VENDOR_STATUS_LABELS) },
        { id: "criticality", label: "Criticality", options: optionsOf(CRITICALITY_LABELS) },
        { id: "report", label: "Report", options: REPORT_STATES },
        {
          id: "connection",
          label: "Connection",
          options: [
            ...Object.entries(VENDOR_CONNECTION_LABELS).map(([value, label]) => ({
              value,
              label,
            })),
            { value: "none", label: "No integration" },
          ],
        },
        {
          id: "subprocessor",
          label: "Subprocessor",
          options: [
            { value: "yes", label: "Subprocessor" },
            { value: "no", label: "Not a subprocessor" },
          ],
        },
      ]}
      haystack={(row) => `${row.name} ${row.domain ?? ""}`}
      kind="vendor"
      label={(row) => row.name}
      loading={loading}
      noun={{ one: "vendor", many: "vendors" }}
      pending={update.isPending}
      rowMenu={(row) =>
        canArchive
          ? [
              row.status === "archived"
                ? {
                    id: "restore",
                    label: "Restore",
                    onSelect: () => update.mutate({ id: row.id, patch: { status: "in_review" } }),
                  }
                : {
                    id: "archive",
                    label: "Archive",
                    onSelect: () => update.mutate({ id: row.id, patch: { status: "archived" } }),
                  },
            ]
          : []
      }
      rows={vendors}
      searchParams={SEARCH_PARAMS}
      searchPlaceholder="Search vendors…"
      sortValues={{
        name: (row) => row.name.toLowerCase(),
        criticality: (row) => String(CRITICALITY_ORDER.indexOf(row.criticality)),
        status: (row) => row.status,
        owner: (row) => nameOf(row.owner_user_id) ?? "",
        review: (row) => row.review_due_at ?? "9999",
        report: (row) => report(row)?.valid_until ?? "",
        subprocessor: (row) => (row.is_subprocessor ? "0" : "1"),
        findings: (row) => openFindings(row),
      }}
      tableId="vendors"
    />
  );
}
