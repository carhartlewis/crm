import { describe, expect, test } from "bun:test";
import { retiredPresetByKey } from "@comp/workflows/presets";
import {
  applyDraftOps,
  compareDefinitions,
  decodeDraftOps,
  draftOf,
  EMPTY_DEFINITION,
  graphOf,
  lineDiff,
  sameDefinition,
} from "./workflow-draft.ts";

const load = {
  key: "load",
  name: "Load the company",
  kind: "read",
  outputs: [{ name: "company", description: "The company." }],
  tools: [{ kind: "comp", tool: "get_company" }],
  code: "export default async function ({ comp }) {\n  return { company: null };\n}\n",
};

const notify = {
  key: "notify",
  name: "Tell the team",
  kind: "notify",
  inputs: [{ name: "company", description: "The company." }],
  code: "export default async function () {\n  return {};\n}\n",
};

const twoSteps = () => {
  const edit = applyDraftOps(EMPTY_DEFINITION, [
    { op: "add_step", node: load, after: ["trigger"] },
    { op: "add_step", node: notify, after: ["load"] },
    {
      op: "set_triggers",
      triggers: [{ type: "event", event: "company.created", enabled: true }],
    },
  ]);

  if (!edit.ok) throw new Error(JSON.stringify(edit.problems));

  return edit.definition;
};

describe("applyDraftOps", () => {
  test("adds steps with defaults and the edges from `after`", () => {
    const definition = twoSteps();

    expect(definition.nodes.map((node) => node.key)).toEqual(["load", "notify"]);
    expect(definition.nodes[1]).toMatchObject({ label: "", agent: null, each: null, tools: [] });
    expect(definition.edges).toEqual([
      { from: "trigger", to: "load" },
      { from: "load", to: "notify" },
    ]);
  });

  test("updates a step, edits its code and replaces text in it exactly once", () => {
    const edit = applyDraftOps(twoSteps(), [
      { op: "update_step", key: "load", patch: { name: "Read the company" } },
      { op: "replace_in_step_code", key: "load", find: "company: null", replace: "company: 1" },
      { op: "edit_step_code", key: "notify", code: "export default async () => ({});" },
    ]);

    expect(edit.ok).toBe(true);

    if (!edit.ok) return;

    expect(edit.definition.nodes[0]?.name).toBe("Read the company");
    expect(edit.definition.nodes[0]?.code).toContain("company: 1");
    expect(edit.definition.nodes[1]?.code).toBe("export default async () => ({});");
    expect(edit.label).toBe("Changed load, edited load's code, edited notify's code");
  });

  test("refuses text that is missing or occurs twice, and saves nothing of the call", () => {
    const missing = applyDraftOps(twoSteps(), [
      { op: "update_step", key: "load", patch: { name: "Changed" } },
      { op: "replace_in_step_code", key: "load", find: "nowhere", replace: "x" },
    ]);

    expect(missing.ok).toBe(false);

    if (!missing.ok) expect(missing.problems[0]?.message).toContain("not in");

    const twice = applyDraftOps(twoSteps(), [
      { op: "replace_in_step_code", key: "load", find: "return", replace: "x" },
      { op: "replace_in_step_code", key: "load", find: "{", replace: "(" },
    ]);

    expect(twice.ok).toBe(false);

    if (!twice.ok) expect(twice.problems[0]?.message).toContain("times");
  });

  test("removing a step removes its edges", () => {
    const edit = applyDraftOps(twoSteps(), [{ op: "remove_step", key: "load" }]);

    expect(edit.ok).toBe(true);

    if (edit.ok) {
      expect(edit.definition.nodes.map((node) => node.key)).toEqual(["notify"]);
      expect(edit.definition.edges).toEqual([]);
    }
  });

  test("refuses a structure the graph cannot run, with the problem's path", () => {
    const loop = applyDraftOps(twoSteps(), [
      {
        op: "set_edges",
        edges: [
          { from: "load", to: "notify" },
          { from: "notify", to: "load" },
        ],
      },
    ]);

    expect(loop.ok).toBe(false);

    if (!loop.ok) expect(loop.problems.map((problem) => problem.path)).toContain("edges");

    const twin = applyDraftOps(twoSteps(), [{ op: "add_step", node: load }]);

    expect(twin.ok).toBe(false);

    const bad = applyDraftOps(twoSteps(), [
      { op: "add_step", node: { key: "Bad Key", name: "x" } },
    ]);

    expect(bad.ok).toBe(false);
  });

  test("a step's key never changes, and the trigger key is not a step", () => {
    expect(
      applyDraftOps(twoSteps(), [{ op: "update_step", key: "load", patch: { key: "other" } }]).ok,
    ).toBe(false);
    expect(
      applyDraftOps(EMPTY_DEFINITION, [{ op: "add_step", node: { key: "trigger", name: "x" } }]).ok,
    ).toBe(false);
  });

  test("rename checks the name; set_manual sets the manual input", () => {
    const named = applyDraftOps(twoSteps(), [
      { op: "rename", name: "Welcome", description: "Says hello" },
      {
        op: "set_manual",
        manual: {
          input: [{ name: "company_id", type: "string", description: "", required: true }],
          subject: { kind: "company", from: "company_id" },
          dedupe: false,
        },
      },
    ]);

    expect(named.ok && named.rename).toEqual({ name: "Welcome", description: "Says hello" });
    expect(named.ok && named.definition.manual?.subject?.kind).toBe("company");
    expect(applyDraftOps(twoSteps(), [{ op: "rename", name: "  " }]).ok).toBe(false);
  });
});

describe("decodeDraftOps", () => {
  test("takes the contract's ops and refuses anything else", () => {
    expect(decodeDraftOps({ ops: [{ op: "remove_step", key: "load" }] })).toEqual([
      { op: "remove_step", key: "load" },
    ]);
    expect(decodeDraftOps({ ops: [] })).toBeNull();
    expect(decodeDraftOps({ ops: [{ op: "drop_table" }] })).toBeNull();
    expect(decodeDraftOps(null)).toBeNull();
  });
});

describe("graphOf", () => {
  test("leaves code out and says which steps have it", () => {
    const graph = graphOf(twoSteps());

    expect(graph.nodes.map((node) => node.hasCode)).toEqual([true, true]);
    expect(JSON.stringify(graph)).not.toContain("export default");
  });
});

describe("draftOf and sameDefinition", () => {
  test("a missing or unreadable draft is the empty draft", () => {
    expect(draftOf(null)).toEqual(EMPTY_DEFINITION);
    expect(draftOf({ nodes: "nope" })).toEqual(EMPTY_DEFINITION);
  });

  test("key order does not make two definitions differ", () => {
    const definition = twoSteps();

    const reordered = draftOf({
      manual: null,
      triggers: definition.triggers.map((trigger) => ({ ...trigger })),
      edges: definition.edges.map((edge) => ({ to: edge.to, from: edge.from })),
      nodes: definition.nodes.map((node) => Object.fromEntries(Object.entries(node).toReversed())),
    });

    expect(sameDefinition(definition, reordered)).toBe(true);
    expect(sameDefinition(definition, EMPTY_DEFINITION)).toBe(false);
  });
});

describe("lineDiff", () => {
  test("marks added and removed lines and keeps common ones", () => {
    expect(lineDiff("a\nb\nc", "a\nx\nc")).toBe("  a\n- b\n+ x\n  c");
    expect(lineDiff("same", "same")).toBe("");
    expect(lineDiff("", "new")).toBe("+ new");
  });
});

describe("compareDefinitions", () => {
  const preset = retiredPresetByKey("research-company");

  if (!preset) throw new Error("research-company preset is missing");

  test("an unchanged workflow is the same as its preset", () => {
    expect(compareDefinitions(preset.definition, preset.definition).same).toBe(true);
  });

  test("names added, removed and changed steps, with a code diff", () => {
    const [first, ...rest] = preset.definition.nodes;

    if (!first) throw new Error("preset has no steps");

    const changed = {
      ...preset.definition,
      nodes: [
        { ...first, code: `${first.code ?? ""}\n// changed` },
        ...rest.slice(1),
        { ...first, key: "extra" },
      ],
      triggers: [],
    };

    const comparison = compareDefinitions(changed, preset.definition);
    const status = Object.fromEntries(comparison.steps.map((step) => [step.key, step.status]));

    expect(status[first.key]).toBe("changed");
    expect(status["extra"]).toBe("added");
    expect(status[rest[0]?.key ?? ""]).toBe("removed");
    expect(comparison.steps.find((step) => step.key === first.key)?.codeDiff).toContain(
      "+ // changed",
    );
    expect(comparison.triggersChanged).toBe(true);
    expect(comparison.same).toBe(false);
  });
});
