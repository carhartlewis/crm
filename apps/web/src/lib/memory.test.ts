import { describe, expect, test } from "bun:test";
import type { Knowledge, MemoryGraph } from "@crm/core/api";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  knowledgePollInterval as interval,
  knowledgeQuery,
  memoryGraphQuery,
  warmMemoryQueries,
} from "./memory.ts";

const knowledge: Knowledge = {
  enabled: true,
  profile: [],
  facts: [],
  sources: [
    { id: "note", kind: "member_note", title: "A note", status: "done", updatedAt: "2026-11-27" },
  ],
};

describe("memory during record research", () => {
  test("an existing note does not stop looking for the agent's new brief", () => {
    expect(interval(knowledge, true)).toBe(4000);
    expect(interval(knowledge, false, 100, 50)).toBe(4000);
  });

  test("keeps polling while saved sources are being processed, after research ends", () => {
    expect(
      interval(
        {
          ...knowledge,
          sources: knowledge.sources.map((source) => ({ ...source, status: "processing" })),
        },
        false,
      ),
    ).toBe(4000);
  });

  test("stops when research and source processing settle, or memory is disabled", () => {
    expect(interval(knowledge, false)).toBe(false);
    expect(interval({ ...knowledge, enabled: false }, true)).toBe(false);
    expect(interval({ ...knowledge, sources: [] }, false, 100, 101)).toBe(false);
  });
});

describe("warming a record's Knowledge tab", () => {
  const target = { companyId: "com_1" };

  const graph: MemoryGraph = { documents: [], totals: { facts: 0, sources: 0 } };

  test("a warm memory is fresh to the next warm, so warming again fetches nothing", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const knowledgeKey = knowledgeQuery("u", "w", target).queryKey;
    const graphKey = memoryGraphQuery("u", "w", target).queryKey;

    client.setQueryData(knowledgeKey, knowledge);
    client.setQueryData(graphKey, graph);

    await warmMemoryQueries(client, "u", "w", target);

    for (const key of [knowledgeKey, graphKey]) {
      expect(client.getQueryState(key)).toMatchObject({ dataUpdateCount: 1, errorUpdateCount: 0 });
    }
  });

  test("the tab shows the warm memory and still re-reads it, since research writes elsewhere", () => {
    const client = new QueryClient();

    client.setQueryData(knowledgeQuery("u", "w", target).queryKey, knowledge);
    client.setQueryData(memoryGraphQuery("u", "w", target).queryKey, graph);

    // The tab reads with its own polling options; they share the warmed entry.
    const tab = [
      new QueryObserver(client, knowledgeQuery("u", "w", target, 100, true)).getCurrentResult(),
      new QueryObserver(client, memoryGraphQuery("u", "w", target)).getCurrentResult(),
    ];

    for (const result of tab) expect(result).toMatchObject({ isPending: false, isStale: true });
  });
});
