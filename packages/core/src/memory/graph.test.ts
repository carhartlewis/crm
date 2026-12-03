import { describe, expect, test } from "bun:test";
import { MEMORY_CORE_ID } from "@comp/core/api";
import { type MemoryRows, toMemoryGraph } from "@comp/core/memory";

const graphFact = (id: string) => ({
  id,
  text: `Fact ${id}`,
  isStatic: false,
  isLatest: true,
  isForgotten: false,
  version: 1,
  createdAt: "2026-11-02T00:00:00Z",
  updatedAt: "2026-11-02T00:00:00Z",
});

const graphSource = (id: string, facts: ReturnType<typeof graphFact>[]) => ({
  id,
  kind: "member_note",
  title: id,
  summary: null,
  status: "done" as const,
  createdAt: id === "research" ? "2026-11-01T00:00:00Z" : "2026-11-03T00:00:00Z",
  updatedAt: "2026-11-03T00:00:00Z",
  facts,
});

/** Sources with their facts as the rows the builder takes. */
function rows(sources: readonly ReturnType<typeof graphSource>[]): MemoryRows {
  return {
    sources: sources.map(({ facts: _facts, ...source }) => source),
    facts: sources.flatMap((source) =>
      source.facts.map((fact) => ({ ...fact, sourceId: source.id })),
    ),
  };
}

describe("the memory graph", () => {
  test("puts the record's website research at the centre, with every other source linked to it", () => {
    const graph = toMemoryGraph(
      "ns",
      rows([
        graphSource("note", [graphFact("f3")]),
        graphSource("website-research", [graphFact("f1"), graphFact("f2")]),
        graphSource("chat", []),
      ]),
      { kind: "company", title: "Roo Capital" },
    );

    const [core, ...sources] = graph.documents;

    expect(graph.documents.map((document) => document.id)).not.toContain(MEMORY_CORE_ID);
    expect(core).toMatchObject({
      id: "website-research",
      title: "Roo Capital",
      documentType: "company",
    });
    expect(core?.memories.map((memory) => [memory.id, memory.memoryRelations])).toEqual([
      ["f1", { chat: "extends" }],
      ["f2", null],
    ]);
    expect(sources.map((document) => document.id)).toEqual(["note", "chat"]);
    expect(sources[0]?.memories[0]?.memoryRelations).toEqual({ "website-research": "derives" });
  });

  test("draws a core for the record until its research lands", () => {
    const graph = toMemoryGraph(
      "ns",
      rows([
        graphSource("research", [graphFact("f1"), graphFact("f2")]),
        graphSource("note", [graphFact("f3")]),
        graphSource("chat", []),
      ]),
      { kind: "workspace", title: "Roadrunner" },
    );

    const [core, ...sources] = graph.documents;

    expect(core).toMatchObject({
      id: MEMORY_CORE_ID,
      title: "Roadrunner",
      documentType: "workspace",
      createdAt: "2026-11-01T00:00:00Z",
      memories: [],
    });

    const relations = Object.fromEntries(
      sources.flatMap((document) =>
        document.memories.map((memory) => [memory.id, memory.memoryRelations]),
      ),
    );

    expect(relations).toEqual({
      f1: { [MEMORY_CORE_ID]: "derives", chat: "extends" },
      f2: null,
      f3: { [MEMORY_CORE_ID]: "derives" },
    });
    expect(graph.totals).toEqual({ sources: 3, facts: 3 });

    expect(
      toMemoryGraph("ns", rows([]), { kind: "workspace", title: "Roadrunner" }).documents,
    ).toEqual([]);
  });

  test.each(["contact", "deal"] as const)(
    "%s uses a stable saved source as its core until research arrives",
    (kind) => {
      const oldest = { ...graphSource("oldest", []), createdAt: "2026-11-01T00:00:00Z" };
      const note = graphSource("note", [graphFact("f1")]);
      const subject = { kind, title: "Acme record" };

      const graph = toMemoryGraph("ns", rows([note, oldest]), subject);

      expect(graph.documents.map((document) => document.id)).toEqual(["oldest", "note"]);
      expect(graph.documents[0]).toMatchObject({ title: subject.title, documentType: kind });
      expect(graph.documents[1]?.memories[0]?.memoryRelations).toEqual({ oldest: "derives" });
      expect(graph.totals).toEqual({ sources: 2, facts: 1 });
      expect(toMemoryGraph("ns", rows([oldest, note]), subject)).toEqual(graph);
      expect(toMemoryGraph("ns", rows([]), subject)).toEqual({
        documents: [],
        totals: { sources: 0, facts: 0 },
      });

      const researched = toMemoryGraph(
        "ns",
        rows([note, oldest, graphSource("website-research", [])]),
        subject,
      );

      expect(researched.documents.map((document) => document.id)).toEqual([
        "website-research",
        "note",
        "oldest",
      ]);
      expect(researched.documents[1]?.memories[0]?.memoryRelations).toEqual({
        "website-research": "derives",
        oldest: "extends",
      });
      expect(researched.totals).toEqual({ sources: 3, facts: 1 });
    },
  );

  test.each(["workspace", "company", "contact", "deal"] as const)(
    "%s research is the only core before any facts have been extracted",
    (kind) => {
      const graph = toMemoryGraph("ns", rows([graphSource("website-research", [])]), {
        kind,
        title: "Acme record",
      });

      expect(graph.documents).toHaveLength(1);
      expect(graph.documents[0]).toMatchObject({
        id: "website-research",
        title: "Acme record",
        documentType: kind,
        memories: [],
      });
      expect(graph.totals).toEqual({ sources: 1, facts: 0 });
    },
  );

  test("draws a fact only under its own source, in the order the rows give", () => {
    const { sources, facts } = rows([graphSource("note", [graphFact("f1")])]);

    const graph = toMemoryGraph(
      "ns",
      {
        sources,
        facts: [
          { ...graphFact("loose"), sourceId: null },
          { ...graphFact("orphan"), sourceId: "deleted" },
          ...facts,
          { ...graphFact("f2"), sourceId: "note" },
        ],
      },
      { kind: "workspace", title: "Roadrunner" },
    );

    expect(graph.documents.flatMap((document) => document.memories.map((fact) => fact.id))).toEqual(
      ["f1", "f2"],
    );
    expect(graph.totals).toEqual({ sources: 1, facts: 2 });
  });
});
