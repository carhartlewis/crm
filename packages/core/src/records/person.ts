import type { FieldSpec } from "./index.ts";

/** The fields members edit on a person, with the rule the API and the editors share (spec 4.11). */
export const PERSON_FIELDS = {
  name: { column: "name", label: "Name", kind: "title", max: 200 },
  email: {
    column: "email",
    label: "Email",
    kind: "required-email",
    placeholder: "ada@example.com",
  },
  title: { column: "title", label: "Title", kind: "text", max: 200 },
  department: { column: "department", label: "Department", kind: "text", max: 200 },
} as const satisfies Record<string, FieldSpec>;
