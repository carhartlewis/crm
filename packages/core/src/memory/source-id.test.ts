import { describe, expect, test } from "bun:test";
import { RESEARCH_SOURCE } from "./graph.ts";
import { copiedSourceId, storeSourceId } from "./source-id.ts";

describe("copied source ids", () => {
  test("each memory's research source gets its own row id", () => {
    const company = copiedSourceId("com_acme00000000000000000000", RESEARCH_SOURCE);
    const contact = copiedSourceId("ctc_wile00000000000000000000", RESEARCH_SOURCE);

    expect(company).not.toBe(contact);
    expect(storeSourceId(company)).toBe(RESEARCH_SOURCE);
    expect(storeSourceId(contact)).toBe(RESEARCH_SOURCE);
  });

  test("the store's id comes back whole, and an id with no owner is left as it is", () => {
    expect(storeSourceId(copiedSourceId("ws1", "note-1a2b"))).toBe("note-1a2b");
    expect(storeSourceId("note-1a2b")).toBe("note-1a2b");
  });
});
