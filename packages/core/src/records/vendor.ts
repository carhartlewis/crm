import type { FieldSpec } from "./index.ts";

/**
 * The fields members edit on a vendor, with the rule the API and the editors share (spec 4.11).
 * The domain is stored as a bare host, such as `okta.com`.
 */
export const VENDOR_FIELDS = {
  name: { column: "name", label: "Name", kind: "title", max: 200 },
  domain: { column: "domain", label: "Website", kind: "domain", placeholder: "example.com" },
} as const satisfies Record<string, FieldSpec>;
