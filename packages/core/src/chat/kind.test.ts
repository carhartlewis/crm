import { describe, expect, test } from "bun:test";
import {
  CHAT_KINDS,
  chatKindOfTools,
  chatKindsBelow,
  higherChatKind,
  isChatKind,
} from "./index.ts";

describe("chat kinds", () => {
  test("a chat that called no mapped tool stays a plain chat", () => {
    expect(chatKindOfTools([])).toBe("chat");
    expect(chatKindOfTools(["bash", "read_file", "connections__comp__list_controls"])).toBe("chat");
  });

  test("searching the web or reading a site makes it research", () => {
    expect(chatKindOfTools(["web_search"])).toBe("research");
    expect(chatKindOfTools(["web_fetch"])).toBe("research");
    expect(chatKindOfTools(["read_website_source"])).toBe("research");
    expect(chatKindOfTools(["save_website_source"])).toBe("research");
    expect(chatKindOfTools(["connections__comp__read_web_page"])).toBe("research");
    expect(chatKindOfTools(["connections__comp__lookup_company"])).toBe("research");
  });

  test("publishing an artifact makes it a preview, and the browser beats both", () => {
    expect(chatKindOfTools(["web_search", "publish_artifact"])).toBe("preview");
    expect(chatKindOfTools(["publish_artifact", "browser", "web_search"])).toBe("browser");
  });

  test("tools match by exact name only", () => {
    expect(chatKindOfTools(["Browser", "browser_x", "comp__read_web_page"])).toBe("chat");
  });

  test("the higher kind wins in either order", () => {
    expect(higherChatKind("research", "evidence")).toBe("evidence");
    expect(higherChatKind("evidence", "research")).toBe("evidence");
    expect(higherChatKind("chat", "chat")).toBe("chat");
  });

  test("a kind can be raised only from the kinds below it", () => {
    expect(chatKindsBelow("chat")).toEqual([]);
    expect(chatKindsBelow("browser")).toEqual(["chat", "research", "preview"]);
    expect(chatKindsBelow("evidence")).toEqual(CHAT_KINDS.slice(0, 4));
  });

  test("only the five kinds are kinds", () => {
    expect(CHAT_KINDS.every(isChatKind)).toBe(true);
    expect(isChatKind("vendor")).toBe(false);
    expect(isChatKind(null)).toBe(false);
  });
});
