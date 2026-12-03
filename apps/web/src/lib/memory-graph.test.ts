import { describe, expect, test } from "bun:test";
import { MEMORY_CORE_ID } from "@comp/core/api";
import { copiedSourceId } from "@comp/core/memory";
import { createCollection, localOnlyCollectionOptions, queryOnce } from "@tanstack/react-db";
import type { MemoryTarget } from "./memory.ts";
import type { MemoryFactRow } from "./memory-facts.ts";
import { syncedMemoryGraph } from "./memory-graph.ts";
import type { MemorySourceRow } from "./memory-sources.ts";
import { memoryQueries } from "./memory-sync.ts";

const WORKSPACE = "org_1";

type Owner = Pick<MemorySourceRow, "company_id" | "contact_id" | "deal_id">;

const NONE: Owner = { company_id: null, contact_id: null, deal_id: null };

const owners = {
  workspace: { id: WORKSPACE, ...NONE },
  acme: { id: "com_acme", ...NONE, company_id: "com_acme" },
  ada: { id: "con_ada", ...NONE, contact_id: "con_ada" },
  bob: { id: "con_bob", ...NONE, contact_id: "con_bob" },
};

type OwnerName = keyof typeof owners;

function source(owner: OwnerName, id: string, createdAt: string, kind = "member_note") {
  const { id: ownerId, ...columns } = owners[owner];

  return {
    id: copiedSourceId(ownerId, id),
    workspace_id: WORKSPACE,
    ...columns,
    kind,
    title: `${owner} ${id}`,
    summary: null,
    status: "done",
    created_at: createdAt,
    updated_at: createdAt,
  } satisfies MemorySourceRow;
}

function fact(
  owner: OwnerName,
  id: string,
  sourceId: string | null,
  createdAt: string,
  flags: Partial<Pick<MemoryFactRow, "is_latest" | "is_forgotten">> = {},
) {
  const { id: ownerId, ...columns } = owners[owner];

  return {
    id,
    workspace_id: WORKSPACE,
    source_id: sourceId === null ? null : copiedSourceId(ownerId, sourceId),
    ...columns,
    text: `fact ${id}`,
    is_static: false,
    is_latest: flags.is_latest ?? true,
    is_forgotten: flags.is_forgotten ?? false,
    version: 1,
    created_at: createdAt,
    updated_at: createdAt,
  } satisfies MemoryFactRow;
}

/** One workspace's copy: every memory's rows in the same two collections, as Electric syncs them. */
const SOURCES = [
  source("workspace", "website-research", "2026-11-01T00:00:00.000Z", "website_research"),
  source("acme", "website-research", "2026-11-02T00:00:00.000Z", "website_research"),
  source("acme", "note-1", "2026-11-05T00:00:00.000Z"),
  source("ada", "note-1", "2026-11-03T00:00:00.000Z"),
  source("ada", "chat-1", "2026-11-04T00:00:00.000Z", "chat"),
  source("bob", "note-1", "2026-11-01T00:00:00.000Z"),
];

const FACTS = [
  fact("workspace", "f-ws", "website-research", "2026-11-01T01:00:00.000Z"),
  fact("acme", "f-acme-old", "website-research", "2026-11-02T01:00:00.000Z"),
  fact("acme", "f-acme-new", "website-research", "2026-11-06T01:00:00.000Z"),
  fact("acme", "f-acme-forgotten", "note-1", "2026-11-05T01:00:00.000Z", { is_forgotten: true }),
  // From a source older than the 60 the copy keeps: ⌘K finds it, the graph does not draw it.
  fact("acme", "f-acme-loose", null, "2026-10-01T00:00:00.000Z"),
  fact("ada", "f-ada-note", "note-1", "2026-11-03T01:00:00.000Z"),
  fact("ada", "f-ada-chat", "chat-1", "2026-11-04T01:00:00.000Z"),
  fact("bob", "f-bob", "note-1", "2026-11-01T01:00:00.000Z"),
];

async function graphOf(target: MemoryTarget, title: string) {
  const queries = memoryQueries(
    target,
    createCollection(
      localOnlyCollectionOptions<MemorySourceRow>({
        getKey: (row) => row.id,
        initialData: SOURCES,
      }),
    ),
    createCollection(
      localOnlyCollectionOptions<MemoryFactRow>({
        getKey: (row) => row.id,
        initialData: FACTS,
      }),
    ),
  );

  const [sources, facts] = await Promise.all([
    queryOnce(queries.sources),
    queryOnce(queries.facts),
  ]);

  return syncedMemoryGraph(WORKSPACE, target, { sources, facts }, title);
}

const factIds = (graph: Awaited<ReturnType<typeof graphOf>>) =>
  Object.fromEntries(
    graph.documents.map((document) => [document.id, document.memories.map((memory) => memory.id)]),
  );

describe("a memory graph from the synced copy", () => {
  test("a company's graph has only its rows, around its research with the company's name", async () => {
    const graph = await graphOf({ companyId: "com_acme" }, "Acme");

    // The copy's row ids carry the owner; the graph has the store's ids again, so research is
    // the core.
    expect(graph.documents.map((document) => document.id)).toEqual(["website-research", "note-1"]);
    expect(graph.documents[0]).toMatchObject({ title: "Acme", documentType: "company" });
    // Newest fact first; the forgotten one is drawn but not counted; the loose one is not drawn.
    expect(factIds(graph)).toEqual({
      "website-research": ["f-acme-new", "f-acme-old"],
      "note-1": ["f-acme-forgotten"],
    });
    expect(graph.totals).toEqual({ sources: 2, facts: 2 });
  });

  test("a contact's graph leaves out other contacts' rows, and its oldest source is the core", async () => {
    const graph = await graphOf({ contactId: "con_ada" }, "Ada Lovelace");

    expect(graph.documents.map((document) => document.id)).toEqual(["note-1", "chat-1"]);
    expect(graph.documents[0]).toMatchObject({ title: "Ada Lovelace", documentType: "contact" });
    expect(factIds(graph)).toEqual({ "note-1": ["f-ada-note"], "chat-1": ["f-ada-chat"] });
  });

  test("the workspace's own graph has only rows with no record", async () => {
    const graph = await graphOf({}, "Comp AI");

    expect(factIds(graph)).toEqual({ "website-research": ["f-ws"] });
    expect(graph.documents[0]).toMatchObject({ title: "Comp AI", documentType: "workspace" });
  });

  test("a deal with nothing copied yet has an empty graph, not a drawn core", async () => {
    const graph = await graphOf({ dealId: "deal_1" }, "Renewal");

    expect(graph).toEqual({ documents: [], totals: { sources: 0, facts: 0 } });
    expect(graph.documents.some((document) => document.id === MEMORY_CORE_ID)).toBe(false);
  });
});
