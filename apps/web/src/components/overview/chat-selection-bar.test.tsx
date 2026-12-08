import { describe, expect, test } from "bun:test";
import type { TableSelection } from "@comp/ui/patterns/data-table/use-table-selection";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatsApi } from "../chat/use-chats.ts";
import { ChatSelectionBar } from "./chat-selection-bar.tsx";

const noop = () => undefined;

const api: ChatsApi = {
  chats: [],
  ready: true,
  chatById: () => undefined,
  layout: { pinned: [], folders: [], recent: [] },
  togglePin: noop,
  moveToFolder: noop,
  addFolder: () => "fld_new",
  renameFolder: noop,
  removeFolder: noop,
  pinChats: noop,
  moveChatsToFolder: noop,
  forgetChats: noop,
};

const selected = (ids: string[]): TableSelection => ({
  ids,
  count: ids.length,
  allSelected: false,
  someSelected: ids.length > 0,
  has: (id) => ids.includes(id),
  toggle: noop,
  toggleAll: noop,
  clear: noop,
});

const render = (ids: string[]) =>
  renderToStaticMarkup(<ChatSelectionBar selection={selected(ids)} api={api} onRequest={noop} />);

describe("Overview selection bar", () => {
  test("is hidden while no chat is selected", () => {
    expect(render([])).toBe("");
  });

  test("counts the selected chats and offers folders, more actions and clearing", () => {
    const html = render(["cht_a", "cht_b"]);

    expect(html).toContain('aria-label="Selected chats"');
    expect(html).toContain("2 selected");
    expect(html).toContain('aria-label="Clear selection"');
    expect(html).toContain("Add to folder");
    expect(html).toContain('aria-label="More actions"');
  });
});
