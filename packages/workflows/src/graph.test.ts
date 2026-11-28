import { describe, expect, test } from "bun:test";
import type { WorkflowDefinition, WorkflowNode } from "./definition.ts";
import {
  downstreamOf,
  readySteps,
  runOutcome,
  stepInputs,
  stepsToSkip,
  topologicalOrder,
} from "./graph.ts";

function step(key: string, inputs: string[] = [], outputs: string[] = []): WorkflowNode {
  return {
    key,
    name: key,
    label: "",
    kind: "process",
    inputs: inputs.map((name) => ({ name, description: "" })),
    outputs: outputs.map((name) => ({ name, description: "" })),
    tools: [],
    code: "export default async () => ({})",
    agent: null,
    each: null,
  };
}

/** trigger → load → (enrich, score) → save; enrich and score run in parallel. */
const diamond: WorkflowDefinition = {
  nodes: [
    step("save", ["company_id", "profile", "score"]),
    step("score", ["company_id"], ["score"]),
    step("enrich", ["company_id"], ["profile"]),
    step("load", [], ["company_id"]),
  ],
  edges: [
    { from: "trigger", to: "load" },
    { from: "load", to: "enrich" },
    { from: "load", to: "score" },
    { from: "enrich", to: "save" },
    { from: "score", to: "save" },
    { from: "load", to: "save" },
  ],
  triggers: [],
  manual: null,
};

describe("topologicalOrder", () => {
  test("puts each step after the steps it waits for, with definition order breaking ties", () => {
    expect(topologicalOrder(diamond.nodes, diamond.edges).map((node) => node.key)).toEqual([
      "load",
      "score",
      "enrich",
      "save",
    ]);
  });

  test("leaves out steps in a cycle", () => {
    const nodes = [step("a"), step("b"), step("c")];

    const edges = [
      { from: "a", to: "b" },
      { from: "b", to: "a" },
    ];

    expect(topologicalOrder(nodes, edges).map((node) => node.key)).toEqual(["c"]);
  });
});

describe("readySteps", () => {
  test("starts with the steps the trigger starts", () => {
    expect(readySteps(diamond, {})).toEqual(["load"]);
  });

  test("runs parallel branches together once their upstream succeeded", () => {
    expect(readySteps(diamond, { load: "succeeded" })).toEqual(["score", "enrich"]);
  });

  test("waits for every upstream step, and never reruns a finished one", () => {
    expect(
      readySteps(diamond, { load: "succeeded", score: "succeeded", enrich: "running" }),
    ).toEqual([]);
    expect(
      readySteps(diamond, { load: "succeeded", score: "succeeded", enrich: "succeeded" }),
    ).toEqual(["save"]);
  });

  test("a waiting step is not ready again until the engine resets it", () => {
    expect(readySteps(diamond, { load: "waiting" })).toEqual([]);
  });
});

describe("downstreamOf and stepsToSkip", () => {
  test("finds every step after a step", () => {
    expect(downstreamOf(diamond, "load").toSorted()).toEqual(["enrich", "save", "score"]);
    expect(downstreamOf(diamond, "score")).toEqual(["save"]);
  });

  test("skips the pending steps after a failure, and leaves running steps alone", () => {
    expect(stepsToSkip(diamond, { load: "succeeded", score: "failed", enrich: "running" })).toEqual(
      ["save"],
    );
    expect(stepsToSkip(diamond, { load: "failed" })).toEqual(["score", "enrich", "save"]);
  });
});

describe("runOutcome", () => {
  test("succeeds when every step succeeded", () => {
    const done = {
      load: "succeeded",
      score: "succeeded",
      enrich: "succeeded",
      save: "succeeded",
    } as const;

    expect(runOutcome(diamond, done)).toBe("succeeded");
  });

  test("keeps running while steps are ready, and waits while a step waits", () => {
    expect(runOutcome(diamond, { load: "succeeded" })).toBe("running");
    expect(runOutcome(diamond, { load: "succeeded", score: "waiting" })).toBe("waiting");
  });

  test("fails once nothing else is running", () => {
    expect(runOutcome(diamond, { load: "succeeded", score: "failed", enrich: "running" })).toBe(
      "waiting",
    );
    expect(
      runOutcome(diamond, {
        load: "succeeded",
        score: "failed",
        enrich: "succeeded",
        save: "skipped",
      }),
    ).toBe("failed");
  });

  test("a skip ends the run as succeeded", () => {
    expect(runOutcome(diamond, { load: "succeeded" }, true)).toBe("succeeded");
  });
});

describe("stepInputs", () => {
  const event = {
    type: "company.created",
    subjectId: "com_1",
    actorUserId: "usr_1",
    occurredAt: "2026-11-28T10:00:00.000Z",
  };

  test("reads each input from the upstream step that outputs it, with the event", () => {
    const inputs = stepInputs(diamond, "save", {
      start: { kind: "event", event },
      outputs: {
        load: { company_id: "com_1", extra: true },
        score: { score: 87 },
        enrich: { profile: { name: "Acme" } },
      },
    });

    expect(inputs).toEqual({
      company_id: "com_1",
      profile: { name: "Acme" },
      score: 87,
      event,
    });
  });

  test("gives null for a missing field, and sets manual, $resume and the item", () => {
    const inputs = stepInputs(diamond, "score", {
      start: { kind: "manual", manual: { company_id: "com_2" } },
      outputs: { load: {} },
      resume: { checked: 2 },
      item: { items: ["a", "b"], index: 3 },
    });

    expect(inputs).toEqual({
      company_id: null,
      manual: { company_id: "com_2" },
      $resume: { checked: 2 },
      items: ["a", "b"],
      item_index: 3,
    });
  });

  test("a scheduled run gets inputs.schedule", () => {
    expect(
      stepInputs(diamond, "load", {
        start: { kind: "schedule", scheduledAt: "2026-11-30T09:00:00.000Z" },
        outputs: {},
      }),
    ).toEqual({ schedule: { scheduledAt: "2026-11-30T09:00:00.000Z" } });
  });
});
