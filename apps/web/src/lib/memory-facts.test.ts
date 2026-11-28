import { describe, expect, test } from "bun:test";
import { factRecord, isCurrentFact, type MemoryFactRow } from "./memory-facts.ts";

const fact = (patch: Partial<MemoryFactRow> = {}): MemoryFactRow => ({
  id: "fact_1",
  workspace_id: "ws_a",
  source_id: "src_1",
  company_id: null,
  contact_id: null,
  deal_id: null,
  text: "Prefers email over calls",
  is_static: false,
  is_latest: true,
  is_forgotten: false,
  version: 1,
  created_at: "2026-11-28T10:00:00.000Z",
  updated_at: "2026-11-28T10:00:00.000Z",
  ...patch,
});

describe("factRecord", () => {
  test("a contact's fact opens that contact, with the contact's memory", () => {
    expect(factRecord(fact({ contact_id: "con_1" }))).toEqual({
      kind: "contact",
      id: "con_1",
      target: { contactId: "con_1" },
    });
  });

  test("a deal's fact opens that deal, and a company's that company", () => {
    expect(factRecord(fact({ deal_id: "deal_1" }))).toEqual({
      kind: "deal",
      id: "deal_1",
      target: { dealId: "deal_1" },
    });
    expect(factRecord(fact({ company_id: "com_1" }))).toEqual({
      kind: "company",
      id: "com_1",
      target: { companyId: "com_1" },
    });
  });

  test("the workspace's own fact has no record", () => {
    expect(factRecord(fact())).toBeNull();
  });
});

describe("isCurrentFact", () => {
  test("⌘K skips forgotten and replaced facts", () => {
    expect(isCurrentFact(fact())).toBe(true);
    expect(isCurrentFact(fact({ is_forgotten: true }))).toBe(false);
    expect(isCurrentFact(fact({ is_latest: false }))).toBe(false);
  });
});
