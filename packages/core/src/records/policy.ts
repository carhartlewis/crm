import type { FieldSpec } from "./index.ts";

/** The fields members edit on a policy, with the rule the API and the editors share (spec 4.11). */
export const POLICY_FIELDS = {
  name: { column: "name", label: "Name", kind: "title", max: 200 },
  description: { column: "description", label: "Description", kind: "prose", max: 2000 },
} as const satisfies Record<string, FieldSpec>;
