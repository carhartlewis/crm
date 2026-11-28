import { describe, expect, test } from "bun:test";
import {
  buildGraphNodes,
  computeEdges,
  DEFAULT_COLORS,
  ForceSimulation,
  type GraphApiDocument,
  positionsOf,
} from "@supermemory/memory-graph/layout";
import { generateMockGraphData } from "@supermemory/memory-graph/mock-data";
import { answerLayoutRequest, createLayoutRun } from "./memory-graph-layout";
import {
  decodePositions,
  encodePositions,
  layoutDocuments,
  type LayoutResponse,
} from "./memory-graph-layout-protocol";

const documents: GraphApiDocument[] = generateMockGraphData({
  documentCount: 6,
  memoriesPerDoc: [2, 6],
  seed: 3,
}).documents;

const nodeCount = documents.reduce((count, document) => count + 1 + document.memories.length, 0);

function positionsFrom(response: LayoutResponse) {
  if ("error" in response) throw new Error(response.error);

  return decodePositions(response.ids, response.xy);
}

describe("answerLayoutRequest", () => {
  test("answers with a position for every node, under the request's id", () => {
    const response = answerLayoutRequest({ id: 7, documents: layoutDocuments(documents) });

    expect(response.id).toBe(7);
    expect(positionsFrom(response).size).toBe(nodeCount);
  });

  test("lays out the same graph the same way every time", () => {
    const request = { id: 1, documents: layoutDocuments(documents) };

    expect(positionsFrom(answerLayoutRequest(request))).toEqual(
      positionsFrom(answerLayoutRequest(request)),
    );
  });

  test("matches the canvas's own layout from empty seeds, whatever the canvas size", () => {
    const canvas = buildGraphNodes(
      documents,
      new Map(),
      null,
      800,
      576,
      DEFAULT_COLORS,
      "theme",
      new Map(),
    );

    const simulation = new ForceSimulation();

    simulation.init(canvas.nodes, computeEdges(documents), "presettle");

    expect(
      positionsFrom(answerLayoutRequest({ id: 1, documents: layoutDocuments(documents) })),
    ).toEqual(positionsOf(canvas.nodes));
  });

  test("needs only the ids and links that layoutDocuments keeps", () => {
    const run = createLayoutRun(documents);

    run.step(() => false);

    expect(
      positionsFrom(answerLayoutRequest({ id: 1, documents: layoutDocuments(documents) })),
    ).toEqual(run.positions());
  });

  test("answers an error instead of throwing", () => {
    // A malformed request on purpose: a source without its facts list.
    const broken = JSON.parse('[{ "id": "doc" }]');

    expect(answerLayoutRequest({ id: 3, documents: broken })).toMatchObject({
      id: 3,
      error: expect.any(String),
    });
  });
});

describe("createLayoutRun", () => {
  test("stepping in slices ends where one go does", () => {
    const whole = createLayoutRun(layoutDocuments(documents));
    const sliced = createLayoutRun(layoutDocuments(documents));
    let slices = 0;

    whole.step(() => false);

    while (!sliced.step(() => true)) {
      slices += 1;
    }

    expect(slices).toBeGreaterThan(1);
    expect(sliced.positions()).toEqual(whole.positions());
  });

  test("an empty graph is done at once", () => {
    const run = createLayoutRun([]);

    expect(run.step(() => true)).toBe(true);
    expect(run.positions().size).toBe(0);
  });
});

describe("seeded nodes (the patched library)", () => {
  const run = createLayoutRun(layoutDocuments(documents));

  run.step(() => false);

  const seeds = run.positions();

  test("a fully seeded graph paints where the seeds put it, with no ticks", () => {
    const built = buildGraphNodes(
      documents,
      new Map(),
      null,
      800,
      576,
      DEFAULT_COLORS,
      "theme",
      seeds,
    );

    const simulation = new ForceSimulation();
    let ticks = 0;

    simulation.tick = () => {
      ticks += 1;
    };

    simulation.init(built.nodes, computeEdges(documents), "still");

    expect(built.fresh).toBe(0);
    expect(ticks).toBe(0);
    expect(simulation.isActive()).toBe(false);
    expect(positionsOf(built.nodes)).toEqual(seeds);
  });

  test("seeds the known nodes and places a new source around them", () => {
    const source: GraphApiDocument = {
      id: "new-source",
      title: "A new note",
      summary: null,
      documentType: "note",
      createdAt: "2026-11-28T00:00:00.000Z",
      updatedAt: "2026-11-28T00:00:00.000Z",
      memories: [],
    };

    const grown = [...documents, source];
    const built = buildGraphNodes(grown, new Map(), null, 800, 576, DEFAULT_COLORS, "theme", seeds);
    const placed = positionsOf(built.nodes);
    const newcomer = placed.get("new-source");
    const reach = Math.max(...[...seeds.values()].map((seed) => Math.hypot(seed.x, seed.y)));

    expect(built.fresh).toBe(1);

    for (const [id, seed] of seeds) expect(placed.get(id)).toEqual(seed);

    expect(Math.hypot(newcomer?.x ?? 0, newcomer?.y ?? 0)).toBeGreaterThan(reach);
  });
});

describe("position encoding", () => {
  test("round-trips through ids and a flat list", () => {
    const positions = new Map([
      ["a", { x: 1.5, y: -2 }],
      ["b", { x: 0, y: 3.25 }],
    ]);

    const { ids, xy } = encodePositions(positions);

    expect(xy).toBeInstanceOf(Float64Array);
    expect(decodePositions(ids, xy)).toEqual(positions);
  });
});
