import { describe, expect, it } from "bun:test";
import { readPartialJson } from "./partial-json";
import type { WorkflowStepView, WorkflowView, WritingCall } from "./types";
import { newKeys, readEditsCall, revealDelay, writingSteps } from "./writing-steps";

const stepView = (key: string): WorkflowStepView => ({
  key,
  name: key,
  label: "",
  kind: "read",
  each: null,
  inputs: [],
  outputs: [],
  grants: [],
  agent: null,
  hasCode: true,
});

const saved: WorkflowView = {
  nodes: [stepView("load")],
  edges: [{ from: "trigger", to: "load" }],
  triggers: [{ kind: "event", sentence: "When a company is created" }],
};

const call = (text: string, state: WritingCall["state"] = "writing"): WritingCall => ({
  id: "call_1",
  text,
  state,
});

describe("readPartialJson", () => {
  it("reads whole JSON as it is", () => {
    expect(readPartialJson('{"a":[1,2]}')).toEqual({ a: [1, 2] });
  });

  it("closes what the stream left open and grows a string as it arrives", () => {
    expect(readPartialJson('{"edits":[{"op":"add_step","name":"Rese')).toEqual({
      edits: [{ op: "add_step", name: "Rese" }],
    });
  });

  it("holds back a key with no value, a half number and a half literal", () => {
    expect(readPartialJson('{"a":1,"b')).toEqual({ a: 1 });
    expect(readPartialJson('{"a":1.')).toEqual({ a: 1 });
    expect(readPartialJson('{"a":tr')).toEqual({});
    expect(readPartialJson("")).toBeUndefined();
  });
});

describe("readEditsCall", () => {
  it("reads the card fields, the edges in either form, and the field written last", () => {
    const edits = readEditsCall(
      '{"edits":[{"op":"add_step","key":"research","after":["load",{"from":"trigger"}],"kind":"agent","name":"Research',
    );

    expect(edits).toEqual([
      {
        op: "add_step",
        key: "research",
        after: ["load", "trigger"],
        kind: "agent",
        name: "Research",
        label: undefined,
        field: "name",
      },
    ]);
  });

  it("never reads code, and drops a half-written kind", () => {
    const [edit] = readEditsCall(
      '{"edits":[{"op":"add_step","key":"a","kind":"pro","code":"export',
    );

    expect(edit?.kind).toBeUndefined();
    expect(edit && "code" in edit).toBe(false);
  });

  it("reads nothing from text that is not an edits call", () => {
    expect(readEditsCall("[1,2]")).toEqual([]);
    expect(readEditsCall("")).toEqual([]);
  });
});

describe("writingSteps", () => {
  it("waits for the key and the edges before a card shows", () => {
    expect(
      writingSteps(saved, [call('{"edits":[{"op":"add_step","key":"resea')]).nodes,
    ).toHaveLength(1);
    expect(
      writingSteps(saved, [call('{"edits":[{"op":"add_step","key":"research","after":["lo')]).nodes,
    ).toHaveLength(1);
  });

  it("adds a card with its edges in once a later field arrives", () => {
    const view = writingSteps(saved, [
      call(
        '{"edits":[{"op":"add_step","key":"research","after":["load","load","ghost"],"name":"Res',
      ),
    ]);

    expect(view.nodes.map((node) => node.key)).toEqual(["load", "research"]);
    expect(view.nodes[1]).toMatchObject({
      name: "Res",
      kind: "process",
      writing: { phase: "adding", field: "name" },
    });
    expect(view.edges).toEqual([
      { from: "trigger", to: "load" },
      { from: "load", to: "research" },
    ]);
  });

  it("marks a step that an edit changes", () => {
    const view = writingSteps(saved, [
      call('{"edits":[{"op":"update_step","key":"load","label":"Reads the comp'),
    ]);

    expect(view.nodes[0]?.writing).toEqual({ phase: "editing", field: "label" });
  });

  it("never marks a built-in step, and never reads a built-in kind from the agent", () => {
    const check: WorkflowView = {
      ...saved,
      nodes: [{ ...stepView("check"), kind: "builtin", hasCode: false }],
    };

    const view = writingSteps(check, [
      call(
        '{"edits":[{"op":"update_step","key":"check","name":"Mine"},{"op":"add_step","key":"x","kind":"builtin","name":"X',
      ),
    ]);

    expect(view.nodes[0]?.writing).toBeUndefined();
    expect(view.nodes[1]?.kind).toBe("process");
  });

  it("names the streaming field only on the last edit of a call that still streams", () => {
    const view = writingSteps(saved, [
      call('{"edits":[{"op":"update_step","key":"load","name":"Load"}]}', "written"),
    ]);

    expect(view.nodes[0]?.writing).toEqual({ phase: "editing", field: undefined });
  });

  it("holds a landed new step's place, plain, until the saved draft has it", () => {
    const text =
      '{"edits":[{"op":"add_step","key":"notify","after":["load"],"name":"Tell the owner"}]}';

    const view = writingSteps(saved, [call(text, "landed")]);

    expect(view.nodes[1]).toMatchObject({ key: "notify", writing: { phase: "settling" } });

    const later = writingSteps({ ...saved, nodes: [...saved.nodes, stepView("notify")] }, [
      call(text, "landed"),
    ]);

    expect(later.nodes.map((node) => node.writing)).toEqual([undefined, undefined]);
  });

  it("drops a card that a landed call removed", () => {
    const view = writingSteps(saved, [
      call('{"edits":[{"op":"add_step","key":"tmp","after":["load"],"name":"x"}]}', "written"),
      call('{"edits":[{"op":"remove_step","key":"tmp"}]}', "landed"),
    ]);

    expect(view.nodes.map((node) => node.key)).toEqual(["load"]);
    expect(view.edges).toEqual(saved.edges);
  });

  it("does not mark a step as edited in the call that adds it", () => {
    const view = writingSteps(saved, [
      call(
        '{"edits":[{"op":"add_step","key":"a","after":["load"],"name":"A"},{"op":"edit_step_code","key":"a","code":"x"}]}',
        "written",
      ),
    ]);

    expect(view.nodes[1]?.writing?.phase).toBe("adding");
  });
});

describe("reveal", () => {
  it("finds the new keys in layout order, never the trigger", () => {
    expect(newKeys(new Set(["load"]), ["trigger", "load", "b", "a"])).toEqual(["b", "a"]);
  });

  it("uses at most four delay groups", () => {
    expect([0, 1, 2, 3, 4, 9].map(revealDelay)).toEqual([
      "0ms",
      "100ms",
      "200ms",
      "300ms",
      "300ms",
      "300ms",
    ]);
  });
});
