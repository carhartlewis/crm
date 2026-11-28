import { describe, expect, test } from "bun:test";
import { isoTimestamp, perRecord, perWorkspace } from "./sync-collections.ts";
import { releaseSynced } from "./synced.ts";

/** A collection that garbage collection can clean up, counting cleanups. */
function fakeCollection(name: string) {
  let cleanedUp: (() => void) | undefined;
  let cleanups = 0;

  return {
    name,
    cleanups: () => cleanups,
    gc: () => cleanedUp?.(),
    cleanup: async (options?: { dependents?: boolean }) => {
      if (!options?.dependents) throw new Error("A live query still reads this collection");

      cleanups += 1;
    },
    on: (_event: "status:cleaned-up", callback: () => void) => {
      cleanedUp = callback;

      return () => {
        cleanedUp = undefined;
      };
    },
  };
}

describe("isoTimestamp", () => {
  test("turns Postgres timestamptz text into ISO", () => {
    expect(isoTimestamp("2026-11-26 23:53:53.944+00")).toBe("2026-11-26T23:53:53.944Z");
    expect(isoTimestamp("2026-11-26 18:00:00-05")).toBe("2026-11-26T23:00:00.000Z");
  });

  test("keeps ISO input and leaves unparseable text alone", () => {
    expect(isoTimestamp("2026-11-26T23:53:53.944Z")).toBe("2026-11-26T23:53:53.944Z");
    expect(isoTimestamp("not a date")).toBe("not a date");
  });
});

describe("perRecord", () => {
  test("one collection per workspace and record, created on first use", () => {
    const made: string[] = [];

    const collection = perRecord((workspaceId, recordId) => {
      made.push(`${workspaceId}/${recordId}`);

      return fakeCollection(recordId);
    });

    expect(collection("ws1", "wfr_1")).toBe(collection("ws1", "wfr_1"));
    expect(collection("ws1", "wfr_2")).not.toBe(collection("ws1", "wfr_1"));
    expect(collection("ws2", "wfr_1")).not.toBe(collection("ws1", "wfr_1"));
    expect(made).toEqual(["ws1/wfr_1", "ws1/wfr_2", "ws2/wfr_1"]);
  });

  test("a collection that garbage collection cleaned up is forgotten: the next use makes a new one", () => {
    const collection = perRecord((_workspaceId, recordId) => fakeCollection(recordId));
    const first = collection("ws1", "wfr_1");

    first.gc();

    const second = collection("ws1", "wfr_1");

    expect(second).not.toBe(first);

    // The old one's late event does not drop the new one.
    first.gc();
    expect(collection("ws1", "wfr_1")).toBe(second);
  });

  test("a workspace switch releases the other workspaces' collections; sign-out all", async () => {
    const collection = perRecord((_workspaceId, recordId) => fakeCollection(recordId));
    const kept = collection("ws1", "wfr_1");
    const released = collection("ws2", "wfr_2");

    await releaseSynced("ws1");

    expect(released.cleanups()).toBe(1);
    expect(kept.cleanups()).toBe(0);
    expect(collection("ws1", "wfr_1")).toBe(kept);
    expect(collection("ws2", "wfr_2")).not.toBe(released);

    await releaseSynced();

    expect(kept.cleanups()).toBe(1);
  });
});

test("leaving a workspace releases the collection with its mounted live queries", async () => {
  const collection = perWorkspace(fakeCollection);
  const first = collection("previous");
  const current = collection("current");
  await releaseSynced("current");
  expect(first.cleanups()).toBe(1);
  expect(current.cleanups()).toBe(0);
});
