import { describe, expect, test } from "bun:test";
import {
  chatLink,
  isShared,
  linkedWorkspace,
  stillPrivate,
  workspaceForLink,
} from "./chat-link.ts";

describe("a chat's share link (ADR 0066)", () => {
  test("names the chat and its workspace", () => {
    expect(chatLink("https://app.example.com", "cht_1", "org_acme")).toBe(
      "https://app.example.com/chats/cht_1?workspace=org_acme",
    );
  });

  test("reads back the workspace it names", () => {
    const link = new URL(chatLink("https://app.example.com", "cht_1", "org_acme"));

    expect(linkedWorkspace(link.search)).toBe("org_acme");
    expect(linkedWorkspace("")).toBeNull();
    expect(linkedWorkspace("?workspace=")).toBeNull();
  });
});

describe("opening a share link", () => {
  test("stays put without a workspace, or in the one it names", () => {
    expect(workspaceForLink(null, "org_acme", ["org_acme"])).toBe("stay");
    expect(workspaceForLink("org_acme", "org_acme", ["org_acme", "org_globex"])).toBe("stay");
  });

  test("switches to another of the member's workspaces first", () => {
    expect(workspaceForLink("org_globex", "org_acme", ["org_acme", "org_globex"])).toBe("switch");
    expect(workspaceForLink("org_globex", null, ["org_globex"])).toBe("switch");
  });

  test("never switches into a workspace the member isn't in", () => {
    expect(workspaceForLink("org_initech", "org_acme", ["org_acme"])).toBe("elsewhere");
  });
});

describe("sharing before copying", () => {
  const chats = [
    { id: "cht_1", shared_at: "2026-12-07T09:00:00.000Z" },
    { id: "cht_2", shared_at: null },
    { id: "cht_3" },
  ];

  test("a chat is shared once it has a time it was shared", () => {
    expect(chats.map(isShared)).toEqual([true, false, false]);
  });

  test("only the private chats are shared before their links are copied", () => {
    expect(stillPrivate(chats)).toEqual(["cht_2", "cht_3"]);
    expect(stillPrivate([chats[0]!])).toEqual([]);
  });
});
