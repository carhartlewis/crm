import { DropdownMenuItem } from "@comp/ui/components/dropdown-menu";
import { BulkActionsMenu } from "@comp/ui/patterns/data-table/bulk-actions";
import {
  DataTable,
  type DataTableColumn,
  type DataTableFacet,
} from "@comp/ui/patterns/data-table/data-table";
import type { ListSearchParams } from "@comp/ui/patterns/data-table/list-search-params";
import { useListTable } from "@comp/ui/patterns/data-table/use-list-table";
import type { SortValues } from "@comp/ui/patterns/data-table/client-table";
import type { TableView } from "@comp/ui/patterns/data-table/table-views";
import { RecordRowMenu, type RecordMenuItem } from "@comp/ui/patterns/record-sheet/record-sheet";
import { type ReactNode, useRef, useState } from "react";
import { useCreateSheet } from "../../lib/create-sheet.ts";
import { type RecordKind, useRecordSheet } from "../../lib/records.ts";
import { noPosition, type ListPosition, useListKeys } from "./use-list-keys.ts";

type Row = {
  readonly id: string;
  readonly created_at: string;
};

/** A bulk action on the selected rows, such as Assign or Archive. */
export interface BulkAction {
  readonly id: string;
  readonly label: string;
  readonly run: (ids: readonly string[]) => void;
}

export interface RecordTableProps<
  R extends Row,
  Tab extends string,
  Facet extends string,
  Column extends string,
> {
  readonly kind: RecordKind;
  readonly tableId: string;
  readonly searchParams: ListSearchParams<Tab, Facet>;
  readonly rows: readonly R[];
  readonly loading: boolean;
  readonly columns: DataTableColumn<R, Column>[];
  readonly facets: DataTableFacet[];
  readonly facetOf: Record<Facet, (row: R) => string | string[]>;
  readonly sortValues: SortValues<R, Column>;
  readonly haystack: (row: R) => string;
  /**
   * Fixed views (spec 4.4). A view with the value `all` is the default: its label replaces "All"
   * and it is not listed twice.
   */
  readonly views?: { items: readonly TableView<R>[]; label: string; allLabel: string };
  readonly label: (row: R) => string;
  readonly noun: { readonly one: string; readonly many: string };
  readonly searchPlaceholder: string;
  readonly blank: { title: string; description: string; action?: ReactNode };
  /** Each row's `…` menu after View details, such as Assign or Archive. */
  readonly rowMenu?: (row: R) => readonly RecordMenuItem[];
  /** Menus at the top of the selection's actions (Assign, Set due date). */
  readonly renderBulkActions?: (ids: readonly string[], clear: () => void) => ReactNode;
  /** Plain bulk actions after them (Complete, Archive). */
  readonly bulkActions?: (ids: readonly string[]) => readonly BulkAction[];
  readonly pending?: boolean;
  /**
   * Opens a row some other way than its sheet, such as a sign-in task's chat: true when it did.
   */
  readonly openRow?: (id: string) => boolean;
}

/**
 * A synced record list: search, filters, sort and column choice run locally, j/k move, Enter
 * opens the record's sheet (mounted in the shell), x selects, and selected rows take bulk
 * actions together.
 */
export function RecordTable<
  R extends Row,
  Tab extends string,
  Facet extends string,
  Column extends string,
>(props: RecordTableProps<R, Tab, Facet, Column>) {
  const [createKind] = useCreateSheet();
  const record = useRecordSheet(props.kind);
  const [position, setPosition] = useState<ListPosition>(noPosition);
  const frame = useRef<HTMLDivElement>(null);

  const list = useListTable({
    tableId: props.tableId,
    searchParams: props.searchParams,
    rows: props.rows,
    loading: props.loading,
    getRowId: (row) => row.id,
    haystack: props.haystack,
    sortValues: props.sortValues,
    facetOf: props.facetOf,
    tieBreak: (left, right) => right.created_at.localeCompare(left.created_at),
    views: props.views,
    noun: props.noun.many,
    searchPlaceholder: props.searchPlaceholder,
    blank: props.blank,
    filtered: `No matching ${props.noun.many}.`,
  });

  const ids = list.visible.map((row) => row.id);

  // Only the keys show the active row. A row opened with the pointer keeps the list's place for
  // j/k, but stays unmarked when its sheet closes.
  const [keyed, setKeyed] = useState(false);

  const openWith = (fromKeys: boolean) => (id: string) => {
    setPosition({ activeId: id, anchorId: null });
    setKeyed(fromKeys);

    if (props.openRow?.(id)) return;

    void record.open(id);
  };

  const open = openWith(false);

  const moveTo = (next: ListPosition) => {
    setPosition(next);
    setKeyed(true);
    list.reveal(next.activeId);
  };

  useListKeys({
    ids,
    position,
    setPosition: moveTo,
    selection: list.selection,
    enabled: !record.anyOpen && createKind === null,
    onOpen: openWith(true),
    onFilter: () => frame.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus(),
  });

  const { tabs } = list.tableProps;
  const selected = list.selection.ids;
  const bulk = props.bulkActions?.(selected) ?? [];
  const bulkMenus = props.renderBulkActions?.(selected, () => list.selection.clear());

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4" ref={frame}>
      <DataTable
        {...list.tableProps}
        tabs={
          tabs
            ? { ...tabs, options: tabs.options.filter((option) => option.value !== "all") }
            : undefined
        }
        activeRowId={keyed ? position.activeId : null}
        columns={props.columns}
        facets={props.facets}
        onRowClick={(row) => open(row.id)}
        rowActions={rowMenu({ open, items: props.rowMenu, label: props.label })}
        selection={
          bulkMenus || bulk.length > 0
            ? {
                state: list.selection,
                rowLabel: props.label,
                actions: (
                  <BulkActionsMenu pending={props.pending ?? false}>
                    {bulkMenus}
                    {bulk.map((action) => (
                      <DropdownMenuItem
                        key={action.id}
                        onClick={() => {
                          action.run(selected);
                          list.selection.clear();
                        }}
                      >
                        {action.label}
                      </DropdownMenuItem>
                    ))}
                  </BulkActionsMenu>
                ),
              }
            : undefined
        }
      />
    </div>
  );
}

/** Each row's `…` menu: View details, then the list's own items. */
function rowMenu<R extends Row>({
  open,
  items,
  label,
}: {
  open: (id: string) => void;
  items: ((row: R) => readonly RecordMenuItem[]) | undefined;
  label: (row: R) => string;
}) {
  return function RowMenu(row: R) {
    return (
      <RecordRowMenu
        items={[
          { id: "open", label: "View details", onSelect: () => open(row.id) },
          ...(items?.(row) ?? []),
        ]}
        label={`Actions for ${label(row)}`}
      />
    );
  };
}

/** Filter options from distinct non-empty values, sorted. */
export const valueOptions = (values: readonly (string | null)[]) =>
  [...new Set(values.filter((value): value is string => value !== null && value !== ""))]
    .toSorted()
    .map((value) => ({ value, label: value }));

/** Assignee or owner filter options: nobody, then every member. */
export function memberFacet(
  id: string,
  label: string,
  members: readonly { id: string; name: string }[],
  none = "Unassigned",
): DataTableFacet {
  return {
    id,
    label,
    options: [
      { value: "none", label: none },
      ...members.map((member) => ({ value: member.id, label: member.name })),
    ],
  };
}
