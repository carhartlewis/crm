import { MEMORY_CORE_ID, type MemoryGraph } from "../api/index.ts";

/**
 * The record's research source: website research for the workspace and companies, the agent's
 * research for contacts and deals. One per memory; the graph draws it as the core (ADR 0026).
 */
export const RESEARCH_SOURCE = "website-research";

/** A saved source of a memory, as the API reads it from the store and the client syncs it. */
export interface MemorySourceRow {
  readonly id: string;
  readonly kind: string | null;
  readonly title: string;
  readonly summary: string | null;
  readonly status: "processing" | "done" | "failed";
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** A fact extracted from a source. A fact with no source in the rows is not drawn. */
export interface MemoryFactRow {
  readonly id: string;
  readonly sourceId: string | null;
  readonly text: string;
  readonly isStatic: boolean;
  readonly isLatest: boolean;
  readonly isForgotten: boolean;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** One memory's sources and facts. Facts keep their order within a source. */
export interface MemoryRows {
  readonly sources: readonly MemorySourceRow[];
  readonly facts: readonly MemoryFactRow[];
}

/** Who a memory is about: the core of its graph. */
export interface GraphCore {
  readonly kind: "workspace" | "company" | "contact" | "deal";
  readonly title: string;
}

type GraphDocument = MemoryGraph["documents"][number];

type GraphMemory = GraphDocument["memories"][number];

type GraphRelation = NonNullable<GraphMemory["relation"]>;

/** The fact that carries a source's link to the core: its first current fact. */
function anchorOf(memories: readonly GraphMemory[]) {
  return memories.find((memory) => memory.isLatest && !memory.isForgotten) ?? memories[0];
}

function withRelations(
  document: GraphDocument,
  memoryId: string,
  relations: Readonly<Record<string, GraphRelation>>,
): GraphDocument {
  return {
    ...document,
    memories: document.memories.map((memory) =>
      memory.id === memoryId
        ? { ...memory, memoryRelations: { ...memory.memoryRelations, ...relations } }
        : memory,
    ),
  };
}

/**
 * Links every other source to the core, as comp-neo does. The graph draws edges only from facts, so
 * a source's anchor fact carries its link. A source with no facts yet (a note still being read)
 * hangs off the core's anchor fact instead, or the first linked fact when the core has none.
 */
function linkToCore(core: GraphDocument, others: readonly GraphDocument[]): GraphDocument[] {
  const linked = others.map((document) => {
    const anchor = anchorOf(document.memories);

    return anchor ? withRelations(document, anchor.id, { [core.id]: "derives" }) : document;
  });

  const empty = linked.flatMap((document) => (document.memories.length === 0 ? [document.id] : []));
  const documents = [core, ...linked];
  const carrier = documents.find((document) => document.memories.length > 0);
  const anchor = carrier && anchorOf(carrier.memories);

  if (!carrier || !anchor || empty.length === 0) return documents;

  const links = Object.fromEntries(empty.map((id) => [id, "extends" as const]));

  return documents.map((document) =>
    document.id === carrier.id ? withRelations(document, anchor.id, links) : document,
  );
}

/** Each source's facts, in their order. */
function factsBySource(facts: readonly MemoryFactRow[]) {
  const grouped = new Map<string, MemoryFactRow[]>();

  for (const fact of facts) {
    if (fact.sourceId === null) continue;

    const found = grouped.get(fact.sourceId);

    if (found) found.push(fact);
    else grouped.set(fact.sourceId, [fact]);
  }

  return grouped;
}

/** Sources and facts in the shape `@supermemory/memory-graph` draws, around their core. */
export function toMemoryGraph(spaceId: string, rows: MemoryRows, subject: GraphCore): MemoryGraph {
  const grouped = factsBySource(rows.facts);

  const documents: GraphDocument[] = rows.sources.map((source) => ({
    id: source.id,
    title: source.title,
    summary: source.summary,
    documentType: source.kind ?? "source",
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
    memories: (grouped.get(source.id) ?? []).map((fact) => ({
      id: fact.id,
      memory: fact.text,
      content: null,
      isStatic: fact.isStatic,
      spaceId,
      isLatest: fact.isLatest,
      isForgotten: fact.isForgotten,
      forgetAfter: null,
      forgetReason: null,
      version: fact.version,
      parentMemoryId: null,
      rootMemoryId: null,
      createdAt: fact.createdAt,
      updatedAt: fact.updatedAt,
      relation: null,
      updatesMemoryId: null,
      nextVersionId: null,
      memoryRelations: null,
    })),
  }));

  const totals = {
    sources: documents.length,
    facts: documents.reduce(
      (total, document) =>
        total + document.memories.filter((fact) => fact.isLatest && !fact.isForgotten).length,
      0,
    ),
  };

  // An empty memory stays empty, so the page shows its empty state.
  if (documents.length === 0) return { documents, totals };

  // Research is the core even while its facts are being extracted. Contacts and deals may
  // only have notes or remembered facts: use their oldest source until research arrives.
  const research = documents.find((document) => document.id === RESEARCH_SOURCE);

  const coreSource =
    research ??
    (subject.kind === "contact" || subject.kind === "deal"
      ? documents.toSorted(
          (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
        )[0]
      : undefined);

  if (coreSource) {
    const core = { ...coreSource, title: subject.title, documentType: subject.kind };

    return {
      documents: linkToCore(
        core,
        documents.filter((document) => document !== coreSource),
      ),
      totals,
    };
  }

  // Before research lands (or with no website), the core is drawn: it has no facts and never opens.
  const since = documents.map((document) => document.createdAt).toSorted()[0] ?? "";

  return {
    documents: linkToCore(
      {
        id: MEMORY_CORE_ID,
        title: subject.title,
        summary: null,
        documentType: subject.kind,
        createdAt: since,
        updatedAt: since,
        memories: [],
      },
      documents,
    ),
    totals,
  };
}
