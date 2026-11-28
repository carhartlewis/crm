import { describe, expect, it } from "bun:test";
import type { StepWriting, WorkflowStepView } from "./types";
import {
  cameraDuration,
  initialShown,
  type KeyTarget,
  keyMove,
  leavesKeyToTarget,
} from "./workflow-canvas";

describe("keyMove", () => {
  it("maps j/k and the up and down arrows to the layout order", () => {
    expect(keyMove("j")).toBe("next");
    expect(keyMove("ArrowDown")).toBe("next");
    expect(keyMove("k")).toBe("previous");
    expect(keyMove("ArrowUp")).toBe("previous");
  });

  it("maps h/l and the side arrows to a move in the row", () => {
    expect(keyMove("h")).toBe("left");
    expect(keyMove("ArrowLeft")).toBe("left");
    expect(keyMove("l")).toBe("right");
    expect(keyMove("ArrowRight")).toBe("right");
  });

  it("leaves every other key to the page", () => {
    expect(keyMove("J")).toBeUndefined();
    expect(keyMove("Enter")).toBeUndefined();
    expect(keyMove("=")).toBeUndefined();
  });
});

describe("cameraDuration", () => {
  it("keeps the duration when there is no keyboard modality and no reduced motion", () => {
    // The test runner has no document and no matchMedia.
    expect(cameraDuration(200)).toBe(200);
  });
});

// A stand-in for a DOM element: `closest` matches when the element or an ancestor is one of `tags`.
const element = (...tags: string[]): KeyTarget => {
  const self: KeyTarget = {
    closest: (selector) =>
      tags.some((tag) => selector.split(",").some((part) => part.trim().startsWith(tag)))
        ? self
        : null,
  };

  return self;
};

describe("leavesKeyToTarget", () => {
  const frame = element("section");

  it("keeps the keys on the frame itself for the canvas", () => {
    expect(leavesKeyToTarget(frame, frame)).toBe(false);
    expect(leavesKeyToTarget(null, frame)).toBe(false);
  });

  it("keeps the keys on a node for the canvas", () => {
    expect(leavesKeyToTarget(element("div"), frame)).toBe(false);
  });

  it("leaves Enter and the arrows to a zoom tool, a link or a field", () => {
    expect(leavesKeyToTarget(element("button"), frame)).toBe(true);
    expect(leavesKeyToTarget(element("a[href]"), frame)).toBe(true);
    expect(leavesKeyToTarget(element("[role='button']"), frame)).toBe(true);
    expect(leavesKeyToTarget(element("input"), frame)).toBe(true);
    expect(leavesKeyToTarget(element("textarea"), frame)).toBe(true);
  });
});

const node = (key: string): WorkflowStepView => ({
  key,
  name: `Step ${key}`,
  label: "Reads the company",
  kind: "read",
  each: null,
  inputs: [],
  outputs: [],
  grants: [],
  agent: null,
  hasCode: true,
});

const writing = (key: string, phase: StepWriting["phase"]): WorkflowStepView => ({
  ...node(key),
  writing: { phase, field: "name" },
});

describe("initialShown", () => {
  it("counts the saved steps as shown, so they do not ease in again", () => {
    expect([...initialShown({ nodes: [node("a"), writing("b", "editing")] })]).toEqual(["a", "b"]);
  });

  it("leaves out the steps the agent adds now, so the first step of a new workflow eases in", () => {
    expect([...initialShown({ nodes: [writing("a", "adding")] })]).toEqual([]);
  });
});
