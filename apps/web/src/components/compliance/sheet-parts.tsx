import { EntityTable, type EntityTableColumn, EntityToolbar } from "@comp/ui/patterns/entity-sheet";
import { useMutation } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { isoToDay } from "../../lib/compliance/fields.ts";
import { saveRecord } from "../../lib/synced-records.ts";
import { ChoiceDetail, DateDetail } from "../records/detail-fields.tsx";
import type { Member } from "./use-compliance.ts";
import { MemberAvatar } from "./visuals.tsx";

/** The part of a synced collection a sheet's edits need. */
type Updatable<R extends object> = Parameters<typeof saveRecord<R>>[0];

/**
 * Saves a sheet's edits to one record: shown at once, settled once the row comes back through
 * sync; a refusal rolls back and says why.
 */
export function useSave<R extends object>(collection: Updatable<R>, id: string | null) {
  const save = useMutation({
    mutationFn: (patch: Partial<R>) => (id ? saveRecord(collection, id, patch) : Promise.resolve()),
    onError: (error) => toast.error(error.message),
  });

  return { set: (patch: Partial<R>) => save.mutate(patch), pending: save.isPending };
}

/** A member picked from the workspace (assignee, owner, approver). */
export function MemberDetail({
  label,
  none,
  members,
  value,
  onSave,
}: {
  label: string;
  none: string;
  members: readonly Member[];
  value: string | null;
  onSave: (value: string | null) => void;
}) {
  return (
    <ChoiceDetail
      label={label}
      none={none}
      onSave={onSave}
      options={members.map((member) => ({
        value: member.id,
        label: member.name,
        mark: <MemberAvatar member={member} />,
      }))}
      value={value}
    />
  );
}

/** A day picked from the calendar, saved as the start of that day. */
export function DayDetail({
  label,
  value,
  onSave,
}: {
  label: string;
  value: string | null;
  onSave: (value: string | null) => void;
}) {
  const day = isoToDay(value);

  return (
    <DateDetail
      display={
        value
          ? new Intl.DateTimeFormat("en-US", {
              month: "short",
              day: "numeric",
              year: "numeric",
            }).format(new Date(value))
          : null
      }
      label={label}
      onSave={(next) => onSave(next ? new Date(`${next}T00:00:00`).toISOString() : null)}
      value={day}
    />
  );
}

/** A sheet tab's list with its toolbar: what it holds, its actions, a note, then the rows. */
export function SheetList<Row>({
  label,
  summary,
  actions,
  note,
  columns,
  rows,
  getRowId,
  onRowClick,
  empty,
}: {
  label: string;
  summary: ReactNode;
  actions?: ReactNode;
  /** One line about the list as a whole, between the toolbar and the rows. */
  note?: ReactNode;
  columns: readonly EntityTableColumn<Row>[];
  rows: readonly Row[];
  getRowId: (row: Row) => string;
  onRowClick?: (row: Row) => void;
  empty: ReactNode;
}) {
  return (
    <>
      <EntityToolbar summary={summary}>{actions}</EntityToolbar>
      {note ? <p className="border-b px-5 py-3 text-pretty text-muted-foreground">{note}</p> : null}
      <EntityTable
        columns={columns}
        empty={empty}
        getRowId={getRowId}
        label={label}
        onRowClick={onRowClick}
        rows={rows}
      />
    </>
  );
}

/** "3 tasks", "1 control". */
export const counted = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** A date as "Mar 3, 2026", or null. */
export const shortDate = (value: string | null) =>
  value
    ? new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(
        new Date(value),
      )
    : null;
