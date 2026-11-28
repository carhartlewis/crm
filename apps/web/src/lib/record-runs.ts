import { parseAsString, useQueryState } from "nuqs";

// The record `…` menu's Workflow runs (spec 8.9): which record's runs are open, in the URL
// (`?runs=<kind>:<id>`), so the list is linkable and Back closes it. Light on purpose: the shell
// and every record list import it, and the list itself loads on demand.

/** The kinds of record whose workflow runs the record `…` menu opens (spec 8.9). */
export const RUN_SUBJECT_KINDS = ["company", "contact", "deal"] as const;

export type RunSubjectKind = (typeof RUN_SUBJECT_KINDS)[number];

/** A record's runs sheet, from `?runs=<kind>:<id>`. Null for anything else. */
export function parseRunsTarget(
  value: string | null,
): { readonly kind: RunSubjectKind; readonly id: string } | null {
  if (!value) return null;

  const at = value.indexOf(":");
  const kind = RUN_SUBJECT_KINDS.find((candidate) => candidate === value.slice(0, at));
  const id = value.slice(at + 1);

  return at > 0 && kind && id ? { kind, id } : null;
}

export const runsTarget = (kind: RunSubjectKind, id: string) => `${kind}:${id}`;

/** The open runs list: its target, and a setter (null closes it). */
export function useRecordRuns() {
  const [value, set] = useQueryState("runs", parseAsString);

  return {
    target: parseRunsTarget(value),
    open: (kind: RunSubjectKind, id: string) => void set(runsTarget(kind, id)),
    close: () => void set(null),
  };
}
