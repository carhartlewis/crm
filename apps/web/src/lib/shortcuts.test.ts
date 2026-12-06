import { describe, expect, test } from "bun:test";
import { askCompAi, pageById, pageForPath, pages, TABS_AFTER_OVERVIEW } from "./pages.ts";
import {
  ariaKeyShortcuts,
  pinnedChatShortcut,
  pinnedShortcut,
  shortcutKeys,
  shortcuts,
  toHotkey,
} from "./shortcuts.ts";

describe("toHotkey", () => {
  test("spells shortcuts the way react-hotkeys-hook matches event.code", () => {
    expect(toHotkey(shortcuts.palette)).toBe("mod+k");
    expect(toHotkey(shortcuts.back)).toBe("mod+bracketleft");
    expect(toHotkey(pinnedShortcut(0)!)).toBe("alt+1");
    expect(toHotkey({ code: "KeyP", mod: true, shift: true })).toBe("mod+shift+p");
  });
});

describe("shortcutKeys", () => {
  test("labels keys for the platform", () => {
    expect(shortcutKeys(shortcuts.back, true)).toEqual(["⌘", "["]);
    expect(shortcutKeys(pinnedShortcut(2)!, false)).toEqual(["Alt", "3"]);
  });

  test("only nine ⌥ numbers exist after ⌥0", () => {
    expect(pinnedShortcut(8)?.code).toBe("Digit9");
    expect(pinnedShortcut(9)).toBeUndefined();
    expect(pinnedShortcut(-1)).toBeUndefined();
  });
});

describe("tab and chat shortcuts", () => {
  test("Overview is ⌥0 and the six tabs after it are ⌥1 to ⌥6", () => {
    expect(pages[0].id).toBe("overview");
    expect(toHotkey(pages[0].shortcut)).toBe("alt+0");
    expect(TABS_AFTER_OVERVIEW).toBe(6);
    expect(
      pages.slice(1).map((page, index) => page.shortcut.code === pinnedShortcut(index)?.code),
    ).toEqual(Array.from({ length: 6 }, () => true));
    expect(pages.slice(1).map((page) => toHotkey(page.shortcut))).toEqual([
      "alt+1",
      "alt+2",
      "alt+3",
      "alt+4",
      "alt+5",
      "alt+6",
    ]);
    expect(pages.map((page) => page.id)).toEqual([
      "overview",
      "tasks",
      "people",
      "policies",
      "vendors",
      "risks",
      "workflows",
    ]);
  });

  test("the first three pinned chats are ⌥7 to ⌥9, and no more", () => {
    expect([0, 1, 2].map((index) => toHotkey(pinnedChatShortcut(index)!))).toEqual([
      "alt+7",
      "alt+8",
      "alt+9",
    ]);
    expect(pinnedChatShortcut(3)).toBeUndefined();
  });
});

describe("Ask Comp AI", () => {
  test("starts a new chat on Overview, on its ⌥0, so the key is bound once", () => {
    expect(askCompAi.label).toBe("Ask Comp AI");
    expect(pageForPath(askCompAi.to)?.id).toBe("overview");
    expect(toHotkey(shortcuts.newChat)).toBe("alt+0");
    expect(askCompAi.shortcut).toBe(shortcuts.newChat);
    expect(toHotkey(pageById("overview").shortcut)).toBe(toHotkey(shortcuts.newChat));
    expect(shortcutKeys(askCompAi.shortcut, true)).toEqual(["⌥", "0"]);
  });

  test("no tab but Overview takes the new chat's key", () => {
    const keys = pages.map((page) => toHotkey(page.shortcut));

    expect(keys.filter((key) => key === toHotkey(shortcuts.newChat))).toEqual(["alt+0"]);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("create shortcuts", () => {
  test("each record kind has its own, all distinct and free of ⌘", () => {
    const keys = [
      shortcuts.newTask,
      shortcuts.newPerson,
      shortcuts.newPolicy,
      shortcuts.newVendor,
      shortcuts.newRisk,
      shortcuts.newWorkflow,
    ].map(toHotkey);

    expect(keys).toEqual([
      "alt+shift+t",
      "alt+shift+p",
      "alt+shift+o",
      "alt+shift+v",
      "alt+shift+r",
      "alt+shift+w",
    ]);
    expect(new Set(keys).size).toBe(keys.length);
    expect(shortcutKeys(shortcuts.newRisk, true)).toEqual(["⌥", "⇧", "R"]);
  });
});

describe("ariaKeyShortcuts", () => {
  test("names keys the way aria-keyshortcuts expects", () => {
    expect(ariaKeyShortcuts(shortcuts.newTask, true)).toBe("Alt+Shift+T");
    expect(ariaKeyShortcuts(shortcuts.back, false)).toBe("Control+[");
    expect(ariaKeyShortcuts(pinnedShortcut(0)!, true)).toBe("Alt+1");
  });
});

describe("every binding", () => {
  test("no two shortcuts share a key, except aliases of one binding", () => {
    const owners = new Map<string, object>();
    const clashes: string[] = [];

    const bindings = [
      ...Object.entries(shortcuts),
      ...[0, 1, 2, 3, 4, 5, 6, 7, 8].map(
        (index) => [`⌥${index + 1}`, pinnedShortcut(index)!] as const,
      ),
    ];

    for (const [name, shortcut] of bindings) {
      const key = toHotkey(shortcut);
      const owner = owners.get(key);

      if (owner && owner !== shortcut) clashes.push(`${name} ${key}`);

      owners.set(key, shortcut);
    }

    expect(clashes).toEqual([]);
  });
});
