import { describe, expect, test } from "bun:test";
import type { WorkflowView } from "@crm/ui/patterns/workflow/types";
import { writingSteps } from "@crm/ui/patterns/workflow/writing-steps";
import {
  createWritingStore,
  editsText,
  type ToolPartLike,
  writingCallOf,
  writingCalls,
} from "./workflow-writing.ts";

const saved: WorkflowView = {
  nodes: [
    {
      key: "load",
      name: "Load the company",
      label: "Companies",
      kind: "read",
      each: null,
      inputs: [],
      outputs: [],
      grants: [],
      agent: null,
      hasCode: true,
    },
  ],
  edges: [{ from: "trigger", to: "load" }],
  triggers: [],
};

const addStep = {
  op: "add_step",
  after: ["load"],
  node: { key: "notify", name: "Tell the owner", label: "Slack", kind: "notify", code: "SECRET" },
};

const part = (patch: Partial<ToolPartLike>): ToolPartLike => ({
  type: "tool",
  callId: "call_1",
  name: "edit_workflow",
  state: "running",
  input: { ops: [addStep] },
  ...patch,
});

describe("reading the agent's edit_workflow calls", () => {
  test("lifts a new step and a patch into flat edits, and drops code", () => {
    const text = editsText({
      ops: [
        addStep,
        { op: "update_step", key: "load", patch: { name: "Load it" } },
        { op: "replace_in_step_code", key: "load", find: "a", replace: "b" },
        { op: "set_edges", edges: [] },
      ],
    });

    expect(JSON.parse(text)).toEqual({
      edits: [
        {
          op: "add_step",
          after: ["load"],
          key: "notify",
          name: "Tell the owner",
          label: "Slack",
          kind: "notify",
          code: null,
        },
        { op: "update_step", key: "load", name: "Load it" },
        { op: "edit_step_code", key: "load", find: null, replace: null },
      ],
    });
    expect(text).not.toContain("SECRET");
  });

  test("reads input that is still streaming, so a step shows once its key and edges are in", () => {
    const streaming =
      '{"ops":[{"op":"add_step","after":["load"],"node":{"key":"notify","name":"Tell th';

    const call = writingCallOf(
      part({ state: "streaming", inputText: streaming, input: undefined }),
    );

    expect(call?.state).toBe("writing");

    const view = writingSteps(saved, call ? [call] : []);
    const card = view.nodes.find((node) => node.key === "notify");

    expect(card?.name).toBe("Tell th");
    expect(card?.writing).toEqual({ phase: "adding", field: "name" });
    expect(view.edges).toContainEqual({ from: "load", to: "notify" });
  });

  test("a key still streaming is not placed yet", () => {
    const streaming = '{"ops":[{"op":"add_step","after":["load"],"node":{"key":"noti';

    const call = writingCallOf(
      part({ state: "streaming", inputText: streaming, input: undefined }),
    );

    expect(writingSteps(saved, call ? [call] : []).nodes).toHaveLength(1);
  });

  test("maps eve's call states, and drops calls that saved nothing", () => {
    expect(writingCallOf(part({ state: "approval" }))?.state).toBe("written");
    expect(
      writingCallOf(part({ state: "completed", output: { ok: true, problems: [] } }))?.state,
    ).toBe("landed");
    expect(
      writingCallOf(part({ state: "completed", output: { ok: false, code: "invalid" } })),
    ).toBeNull();
    expect(writingCallOf(part({ state: "failed" }))).toBeNull();
    expect(writingCallOf(part({ state: "rejected" }))).toBeNull();
    expect(writingCallOf(part({ name: "get_workflow" }))).toBeNull();
    expect(writingCallOf({ type: "text" })).toBeNull();
  });

  test("collects calls from every message, oldest first", () => {
    const calls = writingCalls([
      { parts: [{ type: "text" }, part({ callId: "a", state: "completed", output: {} })] },
      { parts: [part({ callId: "b" })] },
    ]);

    expect(calls.map((call) => [call.id, call.state])).toEqual([
      ["a", "landed"],
      ["b", "written"],
    ]);
  });
});

/** A store on a clock the test moves, counting its notifications. */
function setup() {
  let now = 1000;
  const store = createWritingStore({ now: () => now });
  let notified = 0;

  store.subscribe(() => {
    notified += 1;
  });

  return {
    store,
    tick: (to: number) => {
      now = to;
    },
    notified: () => notified,
  };
}

describe("the writing store", () => {
  test("calls that had landed before the editor opened are history", () => {
    const { store } = setup();

    const landed = store.report("wfk_1", [
      { parts: [part({ callId: "old", state: "completed", output: {} })] },
    ]);

    expect(landed).toBe(false);
    expect(store.calls("wfk_1")).toEqual([]);
  });

  test("a call writes, lands, and leaves once the saved graph is fetched after it landed", () => {
    const { store, tick, notified } = setup();

    store.report("wfk_1", []);
    store.report("wfk_1", [
      { parts: [part({ state: "streaming", inputText: '{"ops":[', input: undefined })] },
    ]);

    expect(store.calls("wfk_1").map((call) => call.state)).toEqual(["writing"]);

    tick(2000);

    const landed = store.report("wfk_1", [
      { parts: [part({ state: "completed", output: { ok: true } })] },
    ]);

    expect(landed).toBe(true);
    expect(store.calls("wfk_1").map((call) => call.state)).toEqual(["landed"]);

    // A fetch that started before the call landed does not have it yet.
    store.settle("wfk_1", 1500);
    expect(store.calls("wfk_1")).toHaveLength(1);

    store.settle("wfk_1", 2500);
    expect(store.calls("wfk_1")).toEqual([]);

    // The chat still holds the call; reporting it again keeps it off the canvas.
    const again = store.report("wfk_1", [
      { parts: [part({ state: "completed", output: { ok: true } })] },
    ]);

    expect(again).toBe(false);
    expect(store.calls("wfk_1")).toEqual([]);
    expect(notified()).toBe(3);
  });

  test("another draft tool that saves refetches the detail once, and draws nothing", () => {
    const { store } = setup();

    const schedule = (patch: Partial<ToolPartLike>) =>
      part({ callId: "sched", name: "set_schedule", input: { every: "day" }, ...patch });

    store.report("wfk_1", [{ parts: [schedule({ callId: "old", state: "completed" })] }]);

    expect(store.report("wfk_1", [{ parts: [schedule({ state: "running" })] }])).toBe(false);
    expect(store.report("wfk_1", [{ parts: [schedule({ state: "completed", output: {} })] }])).toBe(
      true,
    );
    expect(store.report("wfk_1", [{ parts: [schedule({ state: "completed", output: {} })] }])).toBe(
      false,
    );
    expect(
      store.report("wfk_1", [
        {
          parts: [
            schedule({ callId: "refused", state: "completed", output: { ok: false } }),
            part({ callId: "read", name: "get_workflow", state: "completed", output: {} }),
          ],
        },
      ]),
    ).toBe(false);
    expect(store.calls("wfk_1")).toEqual([]);
  });

  test("the snapshot stays the same array until the calls change", () => {
    const { store, notified } = setup();
    const messages = [{ parts: [part({})] }];

    store.report("wfk_1", []);
    store.report("wfk_1", messages);

    const first = store.calls("wfk_1");

    store.report("wfk_1", [{ parts: [part({})] }]);

    expect(store.calls("wfk_1")).toBe(first);
    expect(notified()).toBe(1);
    expect(store.calls("other")).toEqual([]);
  });

  test("ref callbacks report on attach and call back when a call lands", () => {
    const { store } = setup();
    // SAFETY: the ref callbacks only check that a node is attached; they never read it.
    const element = {} as Element;
    let refetched = 0;

    store.reportRef("wfk_1", [], () => {
      refetched += 1;
    })(element);
    store.reportRef("wfk_1", [{ parts: [part({ state: "completed", output: {} })] }], () => {
      refetched += 1;
    })(element);

    expect(refetched).toBe(1);

    store.reportRef("wfk_1", [], () => {
      refetched += 1;
    })(null);
    expect(refetched).toBe(1);

    store.settleRef("wfk_1", Number.MAX_SAFE_INTEGER)(element);
    expect(store.calls("wfk_1")).toEqual([]);

    store.forget("wfk_1");
    expect(store.calls("wfk_1")).toEqual([]);
  });
});
