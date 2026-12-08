import { describe, expect, test } from "bun:test";
import { chatUpdateWrites } from "./chat-writes.ts";

const id = "chat_01";
const sharedAt = "2026-12-07T09:30:00.000Z";

describe("the writes a chat update makes (ADR 0066)", () => {
  test("a rename or a mode change is one PATCH with only what changed", () => {
    expect(chatUpdateWrites(id, { title: "Q4 pipeline" })).toEqual([
      {
        path: "/api/chats/chat_01",
        method: "PATCH",
        body: { title: "Q4 pipeline", permissionMode: undefined },
      },
    ]);
    expect(chatUpdateWrites(id, { permission_mode: "auto" })).toEqual([
      {
        path: "/api/chats/chat_01",
        method: "PATCH",
        body: { title: undefined, permissionMode: "auto" },
      },
    ]);
  });

  test("sharing on and off is its own PUT, and sends no PATCH", () => {
    expect(chatUpdateWrites(id, { shared_at: sharedAt })).toEqual([
      { path: "/api/chats/chat_01/share", method: "PUT", body: { shared: true } },
    ]);
    expect(chatUpdateWrites(id, { shared_at: null })).toEqual([
      { path: "/api/chats/chat_01/share", method: "PUT", body: { shared: false } },
    ]);
  });

  test("a rename with a share makes both writes; no change makes none", () => {
    expect(chatUpdateWrites(id, { title: "Q4", shared_at: sharedAt })).toEqual([
      {
        path: "/api/chats/chat_01",
        method: "PATCH",
        body: { title: "Q4", permissionMode: undefined },
      },
      { path: "/api/chats/chat_01/share", method: "PUT", body: { shared: true } },
    ]);
    expect(chatUpdateWrites(id, {})).toEqual([]);
  });
});
