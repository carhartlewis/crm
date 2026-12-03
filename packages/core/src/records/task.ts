import { TASK_DESCRIPTION_MAX_BYTES } from "../compliance/index.ts";
import type { FieldSpec } from "./index.ts";

/** The fields members edit on a task, with the rule the API and the editors share (spec 4.11). */
export const TASK_FIELDS = {
  title: { column: "title", label: "Title", kind: "title", max: 300 },
  description: {
    column: "description",
    label: "Description",
    kind: "prose",
    max: TASK_DESCRIPTION_MAX_BYTES,
    maxBytes: TASK_DESCRIPTION_MAX_BYTES,
  },
} as const satisfies Record<string, FieldSpec>;
