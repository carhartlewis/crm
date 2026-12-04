import type { DataTableColumn } from "@comp/ui/patterns/data-table/data-table";
import { createListSearchParams } from "@comp/ui/patterns/data-table/list-search-params";
import { DateCell, TextCell } from "@comp/ui/patterns/data-table/table-cells";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  EMPLOYMENT_LABELS,
  labelOf,
  optionsOf,
  PERSON_STATUS_LABELS,
} from "../../lib/compliance/labels.ts";
import { checkCount, peopleCollection } from "../../lib/compliance/people.ts";
import type { Person, PersonCheck } from "../../lib/compliance/rows.ts";
import {
  byId,
  type Member,
  useMembers,
  usePeople,
  usePersonChecks,
} from "../compliance/use-compliance.ts";
import { NameWithMark, PersonMark, Word } from "../compliance/visuals.tsx";
import { RecordTable, valueOptions } from "../records/record-table.tsx";
import { useMinuteClock } from "../../lib/minute-clock.ts";

type Facet = "status" | "employment" | "department" | "checks";

const SEARCH_PARAMS = createListSearchParams<never, Facet>({
  defaultSort: "name",
  defaultDir: "asc",
  facetIds: ["status", "employment", "department", "checks"],
  facetDefaults: { status: ["joining", "active", "leaving"] },
});

type Column =
  | "name"
  | "email"
  | "title"
  | "department"
  | "manager"
  | "employment"
  | "status"
  | "checks"
  | "started";

/** The list's columns; their cells read the joins built in render. */
function personColumns({
  peopleById,
  counted,
  memberOf,
}: {
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly memberOf: (id: string | null) => Member | null;
  readonly counted: (person: Person) => { done: number; all: number };
}): DataTableColumn<Person, Column>[] {
  return [
    {
      id: "name",
      kind: "title",
      header: "Name",
      sortable: true,
      hideable: false,
      cell: (row) => (
        <NameWithMark
          mark={<PersonMark memberOf={memberOf} person={row} />}
          name={row.name}
          strong
        />
      ),
    },
    {
      id: "email",
      kind: "text",
      header: "Email",
      sortable: true,
      cell: (row) => <TextCell>{row.email}</TextCell>,
    },
    {
      id: "title",
      kind: "text",
      header: "Title",
      sortable: true,
      cell: (row) => <TextCell>{row.title}</TextCell>,
    },
    {
      id: "department",
      kind: "text",
      header: "Department",
      sortable: true,
      cell: (row) => <TextCell>{row.department}</TextCell>,
    },
    {
      id: "manager",
      kind: "person",
      header: "Manager",
      sortable: true,
      defaultHidden: true,
      cell: (row) => (
        <TextCell>
          {row.manager_person_id ? (peopleById.get(row.manager_person_id)?.name ?? null) : null}
        </TextCell>
      ),
    },
    {
      id: "employment",
      kind: "status",
      header: "Employment",
      sortable: true,
      cell: (row) => <Word>{labelOf(EMPLOYMENT_LABELS, row.employment)}</Word>,
    },
    {
      id: "status",
      kind: "status",
      header: "Status",
      sortable: true,
      cell: (row) => (
        <Word muted={row.status === "left"}>{labelOf(PERSON_STATUS_LABELS, row.status)}</Word>
      ),
    },
    {
      id: "checks",
      kind: "count",
      header: "Checks",
      sortable: true,
      cell: (row) => {
        const { done, all } = counted(row);

        return <TextCell>{all === 0 ? null : `${done} of ${all}`}</TextCell>;
      },
    },
    {
      id: "started",
      kind: "date",
      header: "Started",
      sortable: true,
      cell: (row) => <DateCell value={row.started_at} />,
    },
  ];
}

/** Everyone who works for the workspace, synced locally. */
export function PeopleTable({ workspaceId }: { userId: string; workspaceId: string }) {
  const collection = peopleCollection(workspaceId);
  const { rows: people, loading } = usePeople(workspaceId);
  const { rows: checks } = usePersonChecks(workspaceId);
  const { memberOf } = useMembers(workspaceId);
  const now = new Date(useMinuteClock());
  const peopleById = byId(people);

  const checksOf = new Map<string, PersonCheck[]>();

  for (const check of checks) {
    checksOf.set(check.person_id, [...(checksOf.get(check.person_id) ?? []), check]);
  }

  const counted = (person: Person) => checkCount(checksOf.get(person.id) ?? [], now);

  const update = useMutation({
    mutationFn: async ({ ids, patch }: { ids: readonly string[]; patch: Partial<Person> }) => {
      await collection
        .update([...ids], (drafts) => {
          for (const draft of drafts) Object.assign(draft, patch);
        })
        .when("settled");
    },
    onError: (error) => toast.error(error.message),
  });

  const columns = personColumns({ peopleById, counted, memberOf });

  return (
    <RecordTable
      blank={{ title: "No people yet", description: "Press ⌥⇧P to add someone." }}
      columns={columns}
      facetOf={{
        status: (row) => row.status,
        employment: (row) => row.employment,
        department: (row) => row.department ?? "",
        checks: (row) => {
          const { done, all } = counted(row);

          return done === all ? "complete" : "incomplete";
        },
      }}
      facets={[
        { id: "status", label: "Status", options: optionsOf(PERSON_STATUS_LABELS) },
        { id: "employment", label: "Employment", options: optionsOf(EMPLOYMENT_LABELS) },
        {
          id: "department",
          label: "Department",
          options: valueOptions(people.map((row) => row.department)),
        },
        {
          id: "checks",
          label: "Checks",
          options: [
            { value: "complete", label: "Complete" },
            { value: "incomplete", label: "Incomplete" },
          ],
        },
      ]}
      haystack={(row) => `${row.name} ${row.email} ${row.title ?? ""} ${row.department ?? ""}`}
      kind="person"
      label={(row) => row.name}
      loading={loading}
      noun={{ one: "person", many: "people" }}
      pending={update.isPending}
      rowMenu={(row) =>
        row.status === "leaving" || row.status === "left"
          ? []
          : [
              {
                id: "leave",
                label: "Mark as left",
                onSelect: () => update.mutate({ ids: [row.id], patch: { status: "leaving" } }),
              },
            ]
      }
      rows={people.filter((row) => !row.archived_at)}
      searchParams={SEARCH_PARAMS}
      searchPlaceholder="Search by name, email or department…"
      sortValues={{
        name: (row) => row.name.toLowerCase(),
        email: (row) => row.email,
        title: (row) => row.title ?? "",
        department: (row) => row.department ?? "",
        manager: (row) =>
          row.manager_person_id ? (peopleById.get(row.manager_person_id)?.name ?? "") : "",
        employment: (row) => row.employment,
        status: (row) => row.status,
        checks: (row) => String(counted(row).done).padStart(4, "0"),
        started: (row) => row.started_at ?? "",
      }}
      tableId="people"
    />
  );
}
