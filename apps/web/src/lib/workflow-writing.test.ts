import { describe, expect, test } from "bun:test";
import type { WorkflowView } from "@comp/ui/patterns/workflow/types";
import { writingSteps } from "@comp/ui/patterns/workflow/writing-steps";
import {
  createWritingStore,
  editsText,
  revisionShows,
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

/** A store, counting its notifications. */
function setup() {
  const store = createWritingStore();
  let notified = 0;

  store.subscribe(() => {
    notified += 1;
  });

  return { store, notified: () => notified };
}

const streaming = (callId = "call_1") =>
  part({ callId, state: "streaming", inputText: '{"ops":[', input: undefined });

const landed = (callId = "call_1") => part({ callId, state: "completed", output: { ok: true } });

describe("revisionShows", () => {
  test("a save has synced once the revision reaches the one it makes", () => {
    expect(revisionShows(4, 4)).toBe(true);
    expect(revisionShows(4, 5)).toBe(true);
    expect(revisionShows(4, 3)).toBe(false);
    expect(revisionShows(undefined, 4)).toBe(false);
    expect(revisionShows(4, undefined)).toBe(false);
  });
});

describe("the writing store", () => {
  test("calls that had landed before the editor opened are history", () => {
    const { store } = setup();

    store.settle("wfk_1", 5);
    store.report("wfk_1", [{ parts: [landed("old")] }]);

    expect(store.calls("wfk_1")).toEqual([]);
  });

  test("a call writes, lands, and leaves once the synced revision holds its save", () => {
    const { store, notified } = setup();

    store.report("wfk_1", []);
    store.settle("wfk_1", 3);
    store.report("wfk_1", [{ parts: [streaming()] }]);

    expect(store.calls("wfk_1").map((call) => call.state)).toEqual(["writing"]);

    store.report("wfk_1", [{ parts: [landed()] }]);

    // The tool answered, but its row has not synced: the call stays on the canvas.
    expect(store.calls("wfk_1").map((call) => call.state)).toEqual(["landed"]);

    store.settle("wfk_1", 3);
    expect(store.calls("wfk_1")).toHaveLength(1);

    store.settle("wfk_1", 4);
    expect(store.calls("wfk_1")).toEqual([]);

    // The chat still holds the call; reporting it again keeps it off the canvas.
    store.report("wfk_1", [{ parts: [landed()] }]);

    expect(store.calls("wfk_1")).toEqual([]);
    expect(notified()).toBe(3);
  });

  test("a row that syncs before the tool answers settles the call as it lands", () => {
    const { store } = setup();

    store.report("wfk_1", []);
    store.settle("wfk_1", 3);
    store.report("wfk_1", [{ parts: [part({ state: "running" })] }]);

    // The save synced first; the call is still running in the chat.
    store.settle("wfk_1", 4);
    expect(store.calls("wfk_1").map((call) => call.state)).toEqual(["written"]);

    store.report("wfk_1", [{ parts: [landed()] }]);
    expect(store.calls("wfk_1")).toEqual([]);
  });

  test("a call in flight when the editor opens never stays, though its save may have synced", () => {
    const { store } = setup();

    // The page loaded mid-call: the chat shows the call running, and the loaded row (revision 4)
    // may already hold its save. Nothing else is written after it.
    store.report("wfk_1", [{ parts: [part({ state: "running" })] }]);
    store.settle("wfk_1", 4);
    store.report("wfk_1", [{ parts: [landed()] }]);

    expect(store.calls("wfk_1")).toEqual([]);

    // A later call counts from the revision after, as usual.
    store.report("wfk_1", [{ parts: [landed(), streaming("b")] }]);
    store.report("wfk_1", [{ parts: [landed(), landed("b")] }]);
    expect(store.calls("wfk_1").map((call) => call.id)).toEqual(["b"]);

    store.settle("wfk_1", 5);
    expect(store.calls("wfk_1")).toEqual([]);
  });

  test("a call seen before the canvas reports a revision takes the first one it reports", () => {
    const { store } = setup();

    store.report("wfk_1", []);
    store.report("wfk_1", [{ parts: [streaming()] }]);
    store.settle("wfk_1", 0);
    store.report("wfk_1", [{ parts: [landed()] }]);

    expect(store.calls("wfk_1")).toHaveLength(1);

    store.settle("wfk_1", 1);
    expect(store.calls("wfk_1")).toEqual([]);
  });

  test("calls in one turn each wait for their own save, even when the next starts first", () => {
    const { store } = setup();

    store.report("wfk_1", []);
    store.settle("wfk_1", 3);
    store.report("wfk_1", [{ parts: [streaming("a")] }]);
    store.report("wfk_1", [{ parts: [landed("a")] }]);
    store.report("wfk_1", [{ parts: [landed("a"), streaming("b")] }]);
    store.settle("wfk_1", 4);

    expect(store.calls("wfk_1").map((call) => call.id)).toEqual(["b"]);

    store.report("wfk_1", [{ parts: [landed("a"), landed("b")] }]);
    expect(store.calls("wfk_1").map((call) => call.id)).toEqual(["b"]);

    store.settle("wfk_1", 5);
    expect(store.calls("wfk_1")).toEqual([]);
  });

  test("a call first seen landed never stays: it leaves with the next revision or at once", () => {
    const { store } = setup();

    store.report("wfk_1", []);
    store.settle("wfk_1", 3);
    store.report("wfk_1", [{ parts: [landed()] }]);

    expect(store.calls("wfk_1")).toEqual([]);
  });

  test("a refused call leaves the canvas at once and takes no revision", () => {
    const { store } = setup();

    store.report("wfk_1", []);
    store.settle("wfk_1", 3);
    store.report("wfk_1", [{ parts: [streaming()] }]);
    store.report("wfk_1", [
      { parts: [part({ state: "completed", output: { ok: false, code: "invalid" } })] },
    ]);

    expect(store.calls("wfk_1")).toEqual([]);

    // The next call's save is the next revision.
    store.report("wfk_1", [{ parts: [streaming("next")] }]);
    store.report("wfk_1", [{ parts: [landed("next")] }]);
    store.settle("wfk_1", 4);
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

  test("ref callbacks report and settle on attach, and do nothing on detach", () => {
    const { store } = setup();
    // SAFETY: the ref callbacks only check that a node is attached; they never read it.
    const element = {} as Element;

    store.reportRef("wfk_1", [])(element);
    store.settleRef("wfk_1", 2)(element);
    store.reportRef("wfk_1", [{ parts: [streaming()] }])(element);
    store.reportRef("wfk_1", [{ parts: [landed()] }])(element);

    expect(store.calls("wfk_1")).toHaveLength(1);

    store.settleRef("wfk_1", 3)(null);
    expect(store.calls("wfk_1")).toHaveLength(1);

    store.settleRef("wfk_1", 3)(element);
    expect(store.calls("wfk_1")).toEqual([]);

    store.forget("wfk_1");
    expect(store.calls("wfk_1")).toEqual([]);
  });
});
