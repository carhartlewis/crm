import { describe, expect, test } from "bun:test";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { pinKey } from "@comp/core/chat";
import {
  forgetChats,
  moveAllToFolder,
  moveToFolder,
  pinAll,
  pinAt,
  recentChats,
  togglePin,
  withStoredRow,
} from "./sidebar-layout.ts";

const chat = () => createId(ID_PREFIXES.chat);
const folder = () => createId(ID_PREFIXES.folder);

const row = (id: string, by: string, at: string) => ({
  id,
  created_by_id: by,
  last_message_at: at,
});

describe("sidebar layout", () => {
  test("pinning adds a chat at the end; pinning again unpins it", () => {
    const id = chat();
    const other = chat();
    const pinned = togglePin([pinKey("chat", other)], pinKey("chat", id));

    expect(pinned).toEqual([`chat:${other}`, `chat:${id}`]);
    expect(togglePin(pinned, pinKey("chat", id))).toEqual([`chat:${other}`]);
  });

  test("a chat moves into one folder at a time, at the top", () => {
    const a = chat();
    const b = chat();
    const renewals = folder();
    const later = folder();

    const folders = moveToFolder(
      [
        { id: renewals, name: "Renewals", chatIds: [a] },
        { id: later, name: "Later", chatIds: [b] },
      ],
      a,
      later,
    );

    expect(folders).toEqual([
      { id: renewals, name: "Renewals", chatIds: [] },
      { id: later, name: "Later", chatIds: [a, b] },
    ]);
  });

  test("a deleted chat leaves Pinned and its folder", () => {
    const id = chat();
    const renewals = folder();

    expect(
      forgetChats(
        {
          pinned: [`chat:${id}`],
          folders: [{ id: renewals, name: "Renewals", chatIds: [id] }],
          recent: [id],
        },
        [id],
      ),
    ).toEqual({
      pinned: [],
      folders: [{ id: renewals, name: "Renewals", chatIds: [] }],
      recent: [],
    });
  });

  test("Recents holds your own unplaced chats, newest message first", () => {
    const pinned = chat();
    const filed = chat();
    const older = chat();
    const newer = chat();
    const teammates = chat();

    const recents = recentChats(
      [
        row(pinned, "me", "2026-11-26T10:00:00Z"),
        row(filed, "me", "2026-11-26T11:00:00Z"),
        row(older, "me", "2026-11-25T09:00:00Z"),
        row(newer, "me", "2026-11-26T12:00:00Z"),
        row(teammates, "them", "2026-11-26T13:00:00Z"),
      ],
      {
        pinned: [`chat:${pinned}`],
        folders: [{ id: folder(), name: "F", chatIds: [filed] }],
        recent: [],
      },
      "me",
    );

    expect(recents.map((item) => item.id)).toEqual([newer, older]);
  });

  test("a chat dropped between pins lands in that slot, and moves if already pinned", () => {
    const order = [pinKey("chat", "x"), pinKey("chat", "y"), pinKey("chat", "a")];

    expect(pinAt(order, pinKey("chat", "b"), 1)).toEqual(["chat:x", "chat:b", "chat:y", "chat:a"]);
    expect(pinAt(order, pinKey("chat", "b"), 3)).toEqual([...order, "chat:b"]);
    expect(pinAt(order, pinKey("chat", "a"), 0)).toEqual(["chat:a", "chat:x", "chat:y"]);
  });

  test("Recents keep a dragged order; chats newer than the drag go above it", () => {
    const chats = [
      row("a", "me", "2026-11-27T03:01:00Z"),
      row("b", "me", "2026-11-27T03:02:00Z"),
      row("c", "me", "2026-11-27T03:03:00Z"),
      row("new", "me", "2026-11-27T03:09:00Z"),
    ];

    const layout = { pinned: [], folders: [], recent: ["b", "a", "c"] };

    expect(recentChats(chats, layout, "me").map((item) => item.id)).toEqual(["new", "b", "a", "c"]);
  });

  test("bulk Pin pins the unpinned chats at the end and never unpins one", () => {
    const pinned = pinKey("chat", "a");
    const order = [pinKey("chat", "x"), pinned];

    expect(pinAll(order, [pinKey("chat", "b"), pinned, pinKey("chat", "c")])).toEqual([
      "chat:x",
      "chat:a",
      "chat:b",
      "chat:c",
    ]);
    expect(pinAll(order, [pinned])).toEqual(order);
  });

  test("several chats move into one folder together, out of any other, at the top", () => {
    const renewals = folder();
    const later = folder();

    const folders = [
      { id: renewals, name: "Renewals", chatIds: ["a", "keep"] },
      { id: later, name: "Later", chatIds: ["old", "b"] },
    ];

    expect(moveAllToFolder(folders, ["a", "b", "c"], later)).toEqual([
      { id: renewals, name: "Renewals", chatIds: ["keep"] },
      { id: later, name: "Later", chatIds: ["a", "b", "c", "old"] },
    ]);
    expect(moveAllToFolder(folders, ["a", "b"], null)).toEqual([
      { id: renewals, name: "Renewals", chatIds: ["keep"] },
      { id: later, name: "Later", chatIds: ["old"] },
    ]);
  });

  test("deleted chats leave Pinned, their folders and Recents in one edit; others stay", () => {
    const renewals = folder();

    expect(
      forgetChats(
        {
          pinned: ["chat:a", "page:tasks", "chat:keep"],
          folders: [{ id: renewals, name: "Renewals", chatIds: ["b", "keep"] }],
          recent: ["a", "keep", "b"],
        },
        ["a", "b"],
      ),
    ).toEqual({
      pinned: ["page:tasks", "chat:keep"],
      folders: [{ id: renewals, name: "Renewals", chatIds: ["keep"] }],
      recent: ["keep"],
    });
  });
});

/** A sidebar sync that holds `stored` and becomes ready when `sync` runs. */
function fakeSync<Row>(stored: Row[] = []) {
  let ready = false;
  const loaded = Promise.withResolvers<void>();

  return {
    values: () => stored,
    isReady: () => ready,
    preload: () => loaded.promise,
    sync: (synced?: Row) => {
      if (synced) stored.push(synced);

      ready = true;
      loaded.resolve();
    },
  };
}

describe("an edit to the sidebar layout", () => {
  test("waits for the stored row before the sync is ready, so it never saves from an empty layout", async () => {
    const source = fakeSync<string>();
    const seen: (string | undefined)[] = [];
    const edit = withStoredRow(source, (stored) => seen.push(stored));

    // Overview's snapshot drew the chats, but the sidebar row hasn't synced yet.
    expect(seen).toEqual([]);

    source.sync("stored row");
    await edit;

    expect(seen).toEqual(["stored row"]);
  });

  test("runs at once with the row, or with none once the sync is ready and none is stored", async () => {
    const seen: (string | undefined)[] = [];

    await withStoredRow(fakeSync(["stored row"]), (stored) => seen.push(stored));

    const empty = fakeSync<string>();

    empty.sync();
    await withStoredRow(empty, (stored) => seen.push(stored));

    expect(seen).toEqual(["stored row", undefined]);
  });
});
