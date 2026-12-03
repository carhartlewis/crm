import type { FieldSpec } from "@comp/core/records";

/**
 * The text fields members edit on each compliance kind, with the rule `normalizeField` checks
 * before a save. The API applies the same limits (`@comp/core/api`).
 */
export const TASK_FIELDS = {
  title: { column: "title", label: "Title", kind: "title" },
  description: { column: "description", label: "Description", kind: "prose" },
} as const satisfies Record<string, FieldSpec>;

export const PERSON_FIELDS = {
  name: { column: "name", label: "Name", kind: "title" },
  email: { column: "email", label: "Email", kind: "email", placeholder: "ada@example.com" },
  title: { column: "title", label: "Title", kind: "text" },
  department: { column: "department", label: "Department", kind: "text" },
} as const satisfies Record<string, FieldSpec>;

export const POLICY_FIELDS = {
  name: { column: "name", label: "Name", kind: "title" },
  description: { column: "description", label: "Description", kind: "prose" },
} as const satisfies Record<string, FieldSpec>;

export const VENDOR_FIELDS = {
  name: { column: "name", label: "Name", kind: "title" },
  domain: { column: "domain", label: "Website", kind: "domain", placeholder: "example.com" },
} as const satisfies Record<string, FieldSpec>;

export const RISK_FIELDS = {
  title: { column: "title", label: "Title", kind: "title" },
  description: { column: "description", label: "Description", kind: "prose" },
  treatment_note: { column: "treatment_note", label: "Treatment note", kind: "prose" },
  scf_risk_id: {
    column: "scf_risk_id",
    label: "SCF risk",
    kind: "text",
    placeholder: "R-AC-4",
    max: 20,
  },
} as const satisfies Record<string, FieldSpec>;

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
