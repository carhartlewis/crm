import type { FieldSpec } from "@comp/core/records";

/**
 * The text fields members edit on a control and a proof, with the rule `normalizeField` checks
 * before a save. Tasks, people, policies, vendors and risks take theirs from `@comp/core/records`
 * (spec 4.11), as the API does.
 */
export const CONTROL_FIELDS = {
  notes: { column: "notes", label: "Notes", kind: "prose" },
  not_applicable_reason: {
    column: "not_applicable_reason",
    label: "Why not applicable",
    kind: "text",
    max: 500,
  },
} as const satisfies Record<string, FieldSpec>;

/** A proof's summary: required, at most 300 characters (`PROOF_SUMMARY_MAX`). */
export const PROOF_SUMMARY_FIELD = {
  column: "summary",
  label: "Summary",
  kind: "text",
  max: 300,
} as const satisfies FieldSpec;

/** A calendar day ("2026-12-03") as an ISO time at the start of that day, or null. */
export const dayToIso = (day: string | null) =>
  day ? new Date(`${day}T00:00:00`).toISOString() : null;

/** An ISO time as its local calendar day, or null. */
export function isoToDay(value: string | null) {
  if (!value) return null;

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return null;

  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${date.getFullYear()}-${month}-${day}`;
}
