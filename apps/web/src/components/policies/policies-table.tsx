import type { DataTableColumn } from "@comp/ui/patterns/data-table/data-table";
import { createListSearchParams } from "@comp/ui/patterns/data-table/list-search-params";
import { DateCell, TextCell } from "@comp/ui/patterns/data-table/table-cells";
import { labelOf, optionsOf, POLICY_STATUS_LABELS } from "../../lib/compliance/labels.ts";
import { isCountingCheck } from "../../lib/compliance/people.ts";
import type { Person, PersonCheck, Policy } from "../../lib/compliance/rows.ts";
import {
  type Member,
  useMembers,
  usePeople,
  usePersonChecks,
  usePolicies,
  usePolicyControls,
} from "../compliance/use-compliance.ts";
import { MemberCell, Word } from "../compliance/visuals.tsx";
import { memberFacet, RecordTable } from "../records/record-table.tsx";
import { useMinuteClock } from "../../lib/minute-clock.ts";

type Facet = "status" | "owner";

const SEARCH_PARAMS = createListSearchParams<never, Facet>({
  defaultSort: "name",
  defaultDir: "asc",
  facetIds: ["status", "owner"],
  facetDefaults: { status: ["draft", "in_review", "published"] },
});

type Column =
  | "name"
  | "status"
  | "owner"
  | "approver"
  | "review"
  | "controls"
  | "signed"
  | "updated";

/** People who should sign: everyone who works for the workspace now. */
const signers = (people: readonly Person[]) =>
  people.filter((person) => !person.archived_at && person.status !== "left");

/** The list's columns; their cells read the joins built in render. */
function policyColumns({
  memberOf,
  controlCount,
  signed,
}: {
  readonly memberOf: (id: string | null) => Member | null;
  readonly controlCount: (policy: Policy) => number;
  readonly signed: (policy: Policy) => { signed: number; all: number };
}): DataTableColumn<Policy, Column>[] {
  return [
    {
      id: "name",
      kind: "title",
      header: "Name",
      sortable: true,
      hideable: false,
      cell: (row) => (
        <span className="block min-w-0 truncate font-medium select-text">{row.name}</span>
      ),
    },
    {
      id: "status",
      kind: "status",
      header: "Status",
      sortable: true,
      cell: (row) => (
        <Word muted={row.status === "archived"}>{labelOf(POLICY_STATUS_LABELS, row.status)}</Word>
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
      id: "approver",
      kind: "person",
      header: "Approver",
      sortable: true,
      cell: (row) => <MemberCell member={memberOf(row.approver_user_id)} />,
    },
    {
      id: "review",
      kind: "date",
      header: "Next review",
      sortable: true,
      cell: (row) => <DateCell value={row.next_review_at} />,
    },
    {
      id: "controls",
      kind: "count",
      header: "Controls",
      sortable: true,
      cell: (row) => <TextCell>{String(controlCount(row))}</TextCell>,
    },
    {
      id: "signed",
      kind: "count",
      header: "Signed",
      sortable: true,
      cell: (row) => {
        const count = signed(row);

        return (
          <TextCell>{row.published_version_id ? `${count.signed} of ${count.all}` : null}</TextCell>
        );
      },
    },
    {
      id: "updated",
      kind: "date",
      header: "Updated",
      sortable: true,
      cell: (row) => <DateCell value={row.updated_at} />,
    },
  ];
}

/** "18 of 20": the people who acknowledged a policy's published version. */
export function signedCount(
  policy: Policy,
  people: readonly Person[],
  checks: readonly PersonCheck[],
  now: Date,
) {
  const expected = signers(people);

  if (!policy.published_version_id) return { signed: 0, all: expected.length };

  const ids = new Set(expected.map((person) => person.id));

  const signed = checks.filter(
    (check) =>
      check.kind === "policy_acknowledgement" &&
      check.subject_id === policy.published_version_id &&
      ids.has(check.person_id) &&
      isCountingCheck(check, now),
  ).length;

  return { signed, all: expected.length };
}

/** The workspace's policies, synced locally. */
export function PoliciesTable({ workspaceId }: { userId: string; workspaceId: string }) {
  const { rows: policies, loading } = usePolicies(workspaceId);
  const { rows: links } = usePolicyControls(workspaceId);
  const { rows: people } = usePeople(workspaceId);
  const { rows: checks } = usePersonChecks(workspaceId);
  const { members, memberOf, nameOf } = useMembers(workspaceId);
  const now = new Date(useMinuteClock());

  const controlCount = (policy: Policy) =>
    links.filter((link) => link.policy_id === policy.id).length;

  const signed = (policy: Policy) => signedCount(policy, people, checks, now);

  const columns = policyColumns({ memberOf, controlCount, signed });

  return (
    <RecordTable
      blank={{ title: "No policies yet", description: "Press ⌥⇧O to write your first one." }}
      columns={columns}
      facetOf={{ status: (row) => row.status, owner: (row) => row.owner_user_id ?? "none" }}
      facets={[
        { id: "status", label: "Status", options: optionsOf(POLICY_STATUS_LABELS) },
        memberFacet("owner", "Owner", members),
      ]}
      haystack={(row) => `${row.name} ${row.description ?? ""}`}
      kind="policy"
      label={(row) => row.name}
      loading={loading}
      noun={{ one: "policy", many: "policies" }}
      rows={policies}
      searchParams={SEARCH_PARAMS}
      searchPlaceholder="Search policies…"
      sortValues={{
        name: (row) => row.name.toLowerCase(),
        status: (row) => row.status,
        owner: (row) => nameOf(row.owner_user_id) ?? "",
        approver: (row) => nameOf(row.approver_user_id) ?? "",
        review: (row) => row.next_review_at ?? "9999",
        controls: (row) => String(controlCount(row)).padStart(4, "0"),
        signed: (row) => String(signed(row).signed).padStart(4, "0"),
        updated: (row) => row.updated_at,
      }}
      tableId="policies"
    />
  );
}
