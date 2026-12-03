import type { FieldSpec } from "./index.ts";

/** The fields members edit on a risk, with the rule the API and the editors share (spec 4.11). */
export const RISK_FIELDS = {
  title: { column: "title", label: "Title", kind: "title", max: 300 },
  description: { column: "description", label: "Description", kind: "prose", max: 4000 },
  category: { column: "category", label: "Category", kind: "text", max: 100 },
  treatment_note: { column: "treatment_note", label: "Treatment note", kind: "prose", max: 4000 },
  scf_risk_id: {
    column: "scf_risk_id",
    label: "SCF risk",
    kind: "text",
    placeholder: "R-AC-4",
    max: 40,
  },
} as const satisfies Record<string, FieldSpec>;
