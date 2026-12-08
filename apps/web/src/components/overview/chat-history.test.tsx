import { describe, expect, test } from "bun:test";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Chat } from "../../lib/chats.ts";
import { deleteChatsCopy } from "../chat/chat-dialogs.tsx";
import { ChatRow } from "./chat-history.tsx";

const root = createRootRoute();
const chatRoute = createRoute({ getParentRoute: () => root, path: "/chats/$chatId" });

const router = createRouter({
  routeTree: root.addChildren([chatRoute]),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const inRouter = (node: ReactNode) =>
  renderToStaticMarkup(<RouterContextProvider router={router}>{node}</RouterContextProvider>);

const chat: Chat = {
  id: "cht_renewals",
  workspace_id: "ws_acme",
  created_by_id: "usr_pat",
  title: "Vendor renewals",
  created_at: "2026-12-07T09:00:00.000Z",
  updated_at: "2026-12-07T09:00:00.000Z",
  last_message_at: "2026-12-07T09:30:00.000Z",
  permission_mode: "manual",
};

const row = (props: { selected: boolean; selecting: boolean; actions?: ReactNode }) =>
  inRouter(
    <ChatRow
      chat={chat}
      selected={props.selected}
      selecting={props.selecting}
      onSelectedChange={() => undefined}
    >
      {props.actions}
    </ChatRow>,
  );

/** The markup of the row's link, from its opening tag to its close. */
const linkOf = (html: string) => html.slice(html.indexOf("<a "), html.indexOf("</a>") + 4);

describe("Overview chat row", () => {
  test("links to its chat, with its checkbox and actions beside the link, not in it", () => {
    const html = row({
      selected: false,
      selecting: false,
      actions: <button type="button">Vendor renewals options</button>,
    });

    const link = linkOf(html);

    expect(link).toContain('href="/chats/cht_renewals"');
    expect(link).toContain("Vendor renewals");
    expect(link).not.toContain('role="checkbox"');
    expect(link).not.toContain("<button");
    expect(html).toContain('aria-label="Select Vendor renewals"');
    expect(html).toContain(">Vendor renewals options<");
  });

  test("a selected row is marked and its checkbox is ticked", () => {
    const html = row({ selected: true, selecting: true });

    expect(html).toMatch(/<li[^>]* data-selected=/);
    expect(html).toContain('aria-checked="true"');
  });

  test("an unselected row is unmarked and its checkbox unticked", () => {
    const html = row({ selected: false, selecting: true });

    expect(html).not.toMatch(/<li[^>]* data-selected=/);
    expect(html).toContain('aria-checked="false"');
  });
});

describe("deleting chats asks first", () => {
  test("one chat is named", () => {
    expect(deleteChatsCopy(["Vendor renewals"])).toEqual({
      title: "Delete this chat?",
      description: "“Vendor renewals” and its messages will be deleted. This can't be undone.",
      confirm: "Delete chat",
    });
  });

  test("several chats are counted", () => {
    expect(deleteChatsCopy(["A", "B", "C"])).toEqual({
      title: "Delete 3 chats?",
      description: "These chats and their messages will be deleted. This can't be undone.",
      confirm: "Delete 3 chats",
    });
  });
});
