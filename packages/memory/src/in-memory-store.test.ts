import { describe, expect, test } from "bun:test";
import { createInMemoryStore } from "./in-memory-store.ts";

const note = {
  sourceId: "note-1",
  workspaceId: "ws1",
  kind: "member_note" as const,
  title: "Note",
  content: "We close deals in Q4.",
  supportingContext: "",
};

describe("the in-memory store", () => {
  test("a source is done at once, or processing until a test settles it", async () => {
    const store = createInMemoryStore();

    await store.putSource("ns", note);

    expect((await store.graph("ns", 10)).map((source) => source.status)).toEqual(["done"]);

    store.markProcessing("ns", "note-1");

    expect((await store.graph("ns", 10)).map((source) => source.status)).toEqual(["processing"]);
    expect((await store.listSources("ns", 10)).map((source) => source.status)).toEqual([
      "processing",
    ]);
    expect((await store.getSource("ns", "note-1"))?.status).toBe("processing");

    store.settle("ns", "note-1");

    expect((await store.listSources("ns", 10)).map((source) => source.status)).toEqual(["done"]);
    expect(() => store.settle("ns", "missing")).toThrow();
  });
});
