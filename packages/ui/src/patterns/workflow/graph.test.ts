import { describe, expect, it } from "bun:test";
import {
  GAP_X,
  GAP_Y,
  type GraphNode,
  graphNodes,
  layoutGraph,
  moveSelection,
  NODE_WIDTH,
  TRIGGER_WIDTH,
  triggerState,
} from "./graph";
import type { RunView, WorkflowStepView, WorkflowView } from "./types";

const step = (id: string, extra: Partial<GraphNode> = {}): GraphNode => ({
  id,
  kind: "step",
  state: "not_run",
  ...extra,
});

const trigger: GraphNode = { id: "trigger", kind: "trigger", state: "not_run", triggerCount: 1 };

const edge = (from: string, to: string) => ({ from, to });

// trigger → a, b; a → c; b → c; c → d
const fanOut = {
  nodes: [trigger, step("a"), step("b"), step("c"), step("d")],
  edges: [
    edge("trigger", "a"),
    edge("trigger", "b"),
    edge("a", "c"),
    edge("b", "c"),
    edge("c", "d"),
  ],
};

describe("layoutGraph", () => {
  it("puts each node one layer below the deepest node it waits for", () => {
    const { positions } = layoutGraph(fanOut.nodes, fanOut.edges);

    const ys = ["trigger", "a", "b", "c", "d"].map((id) => positions.get(id)?.y);

    expect(ys[1]).toBe(ys[2]);
    expect(ys[0]).toBeLessThan(ys[1] ?? 0);
    expect(ys[1]).toBeLessThan(ys[3] ?? 0);
    expect(ys[3]).toBeLessThan(ys[4] ?? 0);
  });

  it("uses the longest path, not the shortest", () => {
    // trigger → a → b, and trigger → b: b is two layers down.
    const { positions } = layoutGraph(
      [trigger, step("a"), step("b")],
      [edge("trigger", "a"), edge("a", "b"), edge("trigger", "b")],
    );

    expect(positions.get("b")?.y).toBeGreaterThan(positions.get("a")?.y ?? 0);
  });

  it("centres each layer on x = 0, in definition order", () => {
    const { positions } = layoutGraph(fanOut.nodes, fanOut.edges);
    const a = positions.get("a");
    const b = positions.get("b");
    const width = NODE_WIDTH * 2 + GAP_X;

    expect(a?.x).toBe(-width / 2);
    expect(b?.x).toBe(-width / 2 + NODE_WIDTH + GAP_X);
    expect(positions.get("trigger")?.x).toBe(-TRIGGER_WIDTH / 2);
    expect(positions.get("c")?.x).toBe(-NODE_WIDTH / 2);
  });

  it("spaces rows by estimates: 48 for the trigger, 104 for a step, plus the grants and error lines", () => {
    const { positions } = layoutGraph(
      [trigger, step("a", { hasGrants: true, hasError: true }), step("b")],
      [edge("trigger", "a"), edge("a", "b")],
    );

    expect(positions.get("a")?.y).toBe(48 + GAP_Y);
    expect(positions.get("b")?.y).toBe(48 + GAP_Y + 104 + 28 + 34 + GAP_Y);
  });

  it("grows the trigger estimate by 18 per extra trigger line", () => {
    const { positions } = layoutGraph(
      [{ ...trigger, triggerCount: 3 }, step("a")],
      [edge("trigger", "a")],
    );

    expect(positions.get("a")?.y).toBe(48 + 36 + GAP_Y);
  });

  it("takes measured heights over estimates, the tallest node in the row", () => {
    const { positions } = layoutGraph(fanOut.nodes, fanOut.edges, {
      measured: new Map([
        ["trigger", 60],
        ["a", 120],
        ["b", 180],
      ]),
    });

    expect(positions.get("a")?.y).toBe(60 + GAP_Y);
    expect(positions.get("c")?.y).toBe(60 + GAP_Y + 180 + GAP_Y);
  });

  it("stacks one node per row by layer", () => {
    const { positions, order } = layoutGraph(fanOut.nodes, fanOut.edges, { stacked: true });

    const ys = order.map((id) => positions.get(id)?.y ?? 0);

    expect(new Set(ys).size).toBe(5);
    expect(order).toEqual(["trigger", "a", "b", "c", "d"]);
    expect(positions.get("a")?.x).toBe(-NODE_WIDTH / 2);
  });

  it("survives a cycle", () => {
    const { positions } = layoutGraph(
      [trigger, step("a"), step("b")],
      [edge("trigger", "a"), edge("a", "b"), edge("b", "a")],
    );

    expect(positions.size).toBe(3);
  });

  it("draws one edge for two edges between the same steps, and none to a missing step", () => {
    const { edges } = layoutGraph(
      [trigger, step("a")],
      [edge("trigger", "a"), edge("trigger", "a"), edge("a", "gone")],
    );

    expect(edges.map((item) => item.id)).toEqual(["trigger:a"]);
  });

  it("gives each edge its state from its ends", () => {
    const { edges } = layoutGraph(
      [
        { ...trigger, state: "succeeded" },
        step("a", { state: "succeeded" }),
        step("b", { state: "running" }),
      ],
      [edge("trigger", "a"), edge("a", "b")],
    );

    expect(edges.map((item) => item.state)).toEqual(["done", "active"]);
  });

  it("orders nodes by y, then x", () => {
    expect(layoutGraph(fanOut.nodes, fanOut.edges).order).toEqual(["trigger", "a", "b", "c", "d"]);
  });
});

describe("moveSelection", () => {
  const layout = layoutGraph(fanOut.nodes, fanOut.edges);

  it("selects the first node when nothing is selected", () => {
    expect(moveSelection(layout, null, "next")).toBe("trigger");
  });

  it("moves through the layout order and stops at the ends", () => {
    expect(moveSelection(layout, "a", "next")).toBe("b");
    expect(moveSelection(layout, "b", "previous")).toBe("a");
    expect(moveSelection(layout, "d", "next")).toBe("d");
    expect(moveSelection(layout, "trigger", "previous")).toBe("trigger");
    expect(moveSelection(layout, "b", "first")).toBe("trigger");
    expect(moveSelection(layout, "b", "last")).toBe("d");
  });

  it("moves sideways only in the same row", () => {
    expect(moveSelection(layout, "a", "right")).toBe("b");
    expect(moveSelection(layout, "b", "left")).toBe("a");
    expect(moveSelection(layout, "b", "right")).toBe("b");
    expect(moveSelection(layout, "c", "left")).toBe("c");
  });

  it("returns null for an empty graph", () => {
    expect(moveSelection({ positions: new Map(), order: [] }, null, "next")).toBeNull();
  });
});

const view = (nodes: WorkflowStepView[]): WorkflowView => ({
  nodes,
  edges: nodes.map((node) => ({ from: "trigger", to: node.key })),
  triggers: [
    { kind: "event", sentence: "When a company is created" },
    { kind: "manual", sentence: "When someone presses Run" },
  ],
});

const stepView = (key: string, extra: Partial<WorkflowStepView> = {}): WorkflowStepView => ({
  key,
  name: key,
  label: "",
  kind: "process",
  each: null,
  inputs: [],
  outputs: [],
  grants: [],
  agent: null,
  hasCode: true,
  ...extra,
});

const run = (extra: Partial<RunView> = {}): RunView => ({
  id: "wfr_1",
  state: "running",
  preview: false,
  queuedAt: null,
  startedAt: "2026-11-28T09:00:00.000Z",
  finishedAt: null,
  steps: {},
  ...extra,
});

describe("graphNodes", () => {
  it("puts the trigger first with its line count, then each step with its run state", () => {
    const nodes = graphNodes(
      view([
        stepView("a", { grants: [{ name: "get_contact", access: "read" }] }),
        stepView("b", { writing: { phase: "adding" } }),
      ]),
      run({
        steps: {
          a: { state: "failed", startedAt: null, finishedAt: null, error: "boom" },
        },
      }),
    );

    expect(nodes[0]).toMatchObject({ id: "trigger", kind: "trigger", triggerCount: 2 });
    expect(nodes[1]).toMatchObject({ id: "a", state: "failed", hasGrants: true, hasError: true });
    expect(nodes[2]).toMatchObject({ id: "b", state: "not_run", writing: "adding" });
  });
});

describe("triggerState", () => {
  it("is done once the run started, and follows the run before that", () => {
    expect(triggerState(null)).toBe("not_run");
    expect(triggerState(run())).toBe("succeeded");
    expect(triggerState(run({ startedAt: null, state: "queued" }))).toBe("queued");
    expect(triggerState(run({ startedAt: null, state: "waiting_slot" }))).toBe("waiting_slot");
    expect(triggerState(run({ startedAt: null, state: "canceled" }))).toBe("canceled");
  });
});
