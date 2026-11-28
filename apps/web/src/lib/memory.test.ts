import { describe, expect, test } from "bun:test";
import { recordOf } from "./memory.ts";

describe("the record a memory is about", () => {
  test("names the record, or null for the workspace's own memory", () => {
    expect(recordOf({ companyId: "com_1" })).toMatchObject({ kind: "company", id: "com_1" });
    expect(recordOf({ contactId: "con_1" })).toMatchObject({ kind: "contact", id: "con_1" });
    expect(recordOf({ dealId: "deal_1" })).toMatchObject({ kind: "deal", id: "deal_1" });
    expect(recordOf({})).toBeNull();
  });
});
