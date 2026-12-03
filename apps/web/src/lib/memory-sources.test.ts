import { describe, expect, test } from "bun:test";
import { newNoteSourceId } from "@comp/core/memory";
import { noteBody, noteRow } from "./memory-sources.ts";

const NOW = new Date("2026-11-28T10:00:00.000Z");

describe("a member's optimistic note", () => {
  test("is a processing source in the record's memory, under the id the API copies it to", () => {
    const noteId = newNoteSourceId();

    const row = noteRow({
      workspaceId: "ws_a",
      target: { contactId: "ctc_1" },
      noteId,
      author: "Alice",
      now: NOW,
    });

    expect(row).toEqual({
      id: `ctc_1:${noteId}`,
      workspace_id: "ws_a",
      company_id: null,
      contact_id: "ctc_1",
      deal_id: null,
      kind: "member_note",
      title: "Note from Alice",
      summary: null,
      status: "processing",
      created_at: "2026-11-28T10:00:00.000Z",
      updated_at: "2026-11-28T10:00:00.000Z",
    });
    expect(noteBody(row, "Prefers email.")).toEqual({
      id: noteId,
      companyId: undefined,
      contactId: "ctc_1",
      dealId: undefined,
      text: "Prefers email.",
    });
  });

  test("the workspace's own note goes under the workspace's id; no name reads as a member", () => {
    const row = noteRow({
      workspaceId: "ws_a",
      target: {},
      noteId: "note-1",
      author: null,
      now: NOW,
    });

    expect(row).toMatchObject({
      id: "ws_a:note-1",
      company_id: null,
      contact_id: null,
      deal_id: null,
      title: "Note from a member",
    });
    expect(noteBody(row, "Hi")).toMatchObject({ id: "note-1", companyId: undefined });
  });
});
