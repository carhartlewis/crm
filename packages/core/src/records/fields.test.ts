import { describe, expect, test } from "bun:test";
import {
  normalizeField,
  PERSON_FIELDS,
  POLICY_FIELDS,
  RISK_FIELDS,
  TASK_FIELDS,
  VENDOR_FIELDS,
} from "./index.ts";

describe("compliance record fields (spec 4.11)", () => {
  test("a person's email is required, lower case and at most 254 characters", () => {
    expect(normalizeField(PERSON_FIELDS.email, " Pat@Example.COM ")).toEqual({
      ok: true,
      value: "pat@example.com",
    });
    expect(normalizeField(PERSON_FIELDS.email, "")).toEqual({
      ok: false,
      message: "Enter an email",
    });
    expect(normalizeField(PERSON_FIELDS.email, `${"a".repeat(250)}@x.io`).ok).toBe(false);
  });

  test("titles and prose take each kind's own limit", () => {
    expect(normalizeField(RISK_FIELDS.title, "x".repeat(300)).ok).toBe(true);
    expect(normalizeField(RISK_FIELDS.title, "x".repeat(301)).ok).toBe(false);
    expect(normalizeField(POLICY_FIELDS.description, "x".repeat(2001)).ok).toBe(false);
    expect(normalizeField(RISK_FIELDS.scf_risk_id, "R-AC-4")).toEqual({
      ok: true,
      value: "R-AC-4",
    });
  });

  test("a task description is at most 4 KB, counted in bytes", () => {
    expect(normalizeField(TASK_FIELDS.description, "é".repeat(2048)).ok).toBe(true);
    expect(normalizeField(TASK_FIELDS.description, "é".repeat(2049))).toEqual({
      ok: false,
      message: "Keep it under 4 KB",
    });
  });

  test("a vendor's website is stored as its bare host", () => {
    expect(normalizeField(VENDOR_FIELDS.domain, "https://www.Okta.com/pricing")).toEqual({
      ok: true,
      value: "okta.com",
    });
    expect(normalizeField(VENDOR_FIELDS.domain, "")).toEqual({ ok: true, value: null });
  });
});
