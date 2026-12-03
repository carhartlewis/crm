import { parseAsString, parseAsStringLiteral, useQueryState, useQueryStates } from "nuqs";

/** The records that can be created from anywhere in the app (`?create=<kind>`). */
export const CREATE_KINDS = ["task", "person", "policy", "vendor", "risk"] as const;

export type CreateKind = (typeof CREATE_KINDS)[number];

/**
 * Which create sheet is open. Sheets open from hotkeys anywhere in the app, so their state lives
 * in the URL at the shell level (linkable, back-button safe), not in a page.
 */
export function useCreateSheet() {
  return useQueryState("create", parseAsStringLiteral(CREATE_KINDS));
}

/**
 * The record a new task starts linked to, such as `control:ctl_…` from a control's Tasks tab.
 */
export function useCreateFor() {
  return useQueryState("createFor", parseAsString);
}

/** Opens a create sheet, optionally linked to a record (`control:<id>`, `person:<id>`). */
export function useOpenCreate() {
  const [, set] = useQueryStates({
    create: parseAsStringLiteral(CREATE_KINDS),
    createFor: parseAsString,
  });

  return (kind: CreateKind, attachTo?: string) =>
    set({ create: kind, createFor: attachTo ?? null });
}

/** The kinds a new task can start linked to. */
const LINK_KINDS = ["control", "risk", "person", "vendor", "policy"] as const;

export type TaskLinkKind = (typeof LINK_KINDS)[number];

/** Splits a `createFor` value into its kind and id; anything else links nothing. */
export function parseCreateFor(value: string | null): { kind: TaskLinkKind; id: string } | null {
  const [kind, id] = value?.split(":") ?? [];
  const known = LINK_KINDS.find((entry) => entry === kind);

  return known && id ? { kind: known, id } : null;
}
