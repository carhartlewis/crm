import { describe, expect, test } from "bun:test";
import { RESEARCH_SOURCE } from "./graph.ts";
import { copiedSourceId, isNoteSourceId, newNoteSourceId, storeSourceId } from "./source-id.ts";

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

  test("a new note id is valid; anything else, or a copied row id, is not", () => {
    expect(isNoteSourceId(newNoteSourceId())).toBe(true);
    expect(newNoteSourceId()).not.toBe(newNoteSourceId());
    expect(isNoteSourceId("note-8f14e45f-ceea-467a-9b3c-2f6a1d0b7c11")).toBe(true);

    for (const id of [
      "",
      "note-",
      "note-1a2b",
      "website-research",
      "agent_fact-8f14e45f-ceea-467a-9b3c-2f6a1d0b7c11",
      "note-8F14E45F-CEEA-467A-9B3C-2F6A1D0B7C11",
      "note-8f14e45f-ceea-167a-9b3c-2f6a1d0b7c11",
      "note-8f14e45f-ceea-467a-9b3c-2f6a1d0b7c11 ",
      "ws1:note-8f14e45f-ceea-467a-9b3c-2f6a1d0b7c11",
    ]) {
      expect(isNoteSourceId(id)).toBe(false);
    }
  });
});
