import { describe, expect, test } from "bun:test";
import {
  BUILTIN_STEP_KEY,
  builtinAction,
  CHECK_IDS,
  CHECKS,
  checkDefinition,
  checkIdOf,
  checkIdOfAction,
  checkPresetKey,
  checkStartText,
  isCheckPresetKey,
  SCAN_CHECK_ID,
} from "./checks.ts";
import {
  decodeDefinition,
  definitionProblems,
  hasStart,
  MAX_TRIGGERS,
  publishProblems,
  type WorkflowDefinition,
  type WorkflowNode,
} from "./definition.ts";
import { EVENT_TYPES, type EventType } from "./events.ts";
import { LOCKED_MESSAGE, lockedProblems, mergeLocked, type WorkflowPreset } from "./presets.ts";

const SIGNAL_EVENTS: readonly EventType[] = [
  "person.added",
  "person.updated",
  "policy.published",
  "vendor.created",
];

const preset = (id = "signals" as const, events = SIGNAL_EVENTS): WorkflowPreset => ({
  key: checkPresetKey(id),
  version: 3,
  name: CHECKS[id].name,
  description: CHECKS[id].description,
  concurrency: 5,
  definition: checkDefinition(id, events),
});

const slack: WorkflowNode = {
  key: "post",
  name: "Post to Slack",
  label: "#security",
  kind: "notify",
  inputs: [{ name: "summary", description: "What the check wrote" }],
  outputs: [],
  tools: [],
  code: "export default async () => ({})",
  agent: null,
  each: null,
};

/** The check with a Slack step added after its built-in step. */
const withSlack = (definition: WorkflowDefinition): WorkflowDefinition => ({
  ...definition,
  nodes: [...definition.nodes, slack],
  edges: [...definition.edges, { from: BUILTIN_STEP_KEY, to: "post" }],
});

describe("CHECKS", () => {
  test("has one entry per check, with a name, a description and a pause warning", () => {
    expect(Object.keys(CHECKS).toSorted()).toEqual([...CHECK_IDS].toSorted());

    for (const id of CHECK_IDS) {
      expect(CHECKS[id].name.length).toBeGreaterThan(0);
      expect(CHECKS[id].description.length).toBeGreaterThan(0);
      expect(CHECKS[id].pauseWarning).toContain("until you resume");
    }
  });

  test("preset keys round-trip, and other keys are not checks", () => {
    for (const id of CHECK_IDS) {
      expect(checkIdOf(checkPresetKey(id))).toBe(id);
      expect(checkIdOfAction(builtinAction(id))).toBe(id);
    }

    expect(checkIdOf("research-company")).toBeNull();
    expect(checkIdOf("check:nothing")).toBeNull();
    expect(checkIdOf(null)).toBeNull();
    expect(isCheckPresetKey("check:signals")).toBe(true);
    expect(isCheckPresetKey("fill-field")).toBe(false);
    expect(builtinAction(SCAN_CHECK_ID)).toBe("scans:scan");
    expect(builtinAction("evidence")).toBe("hub:evidence");
  });

  test("the start line counts events, or names the scan interval", () => {
    expect(checkStartText("signals", 35)).toBe("Starts on 35 events");
    expect(checkStartText("people-directory", 1)).toBe("Starts on 1 event");
    expect(checkStartText(SCAN_CHECK_ID, 0)).toBe("On each connection's scan interval");
  });
});

describe("checkDefinition", () => {
  test("one locked step from the trigger, one trigger per event, no manual input", () => {
    const definition = checkDefinition("signals", [...SIGNAL_EVENTS, "person.added"]);

    expect(definition.nodes).toHaveLength(1);
    expect(definition.nodes[0]).toMatchObject({
      key: "check",
      kind: "builtin",
      label: "Built in",
      code: null,
      builtin: { action: "hub:signals" },
    });
    expect(definition.edges).toEqual([{ from: "trigger", to: "check" }]);
    expect(definition.triggers.map((trigger) => trigger.type === "event" && trigger.event)).toEqual(
      [...SIGNAL_EVENTS],
    );
    expect(definition.manual).toBeNull();
  });

  test("decodes and can publish, with more triggers than a member's workflow may have", () => {
    const many = checkDefinition("signals", EVENT_TYPES.slice(0, 40));

    expect(many.triggers).toHaveLength(40);
    expect(decodeDefinition(many).ok).toBe(true);
    expect(publishProblems(many)).toEqual([]);
    expect(hasStart(checkDefinition(SCAN_CHECK_ID, []))).toBe(true);
    expect(publishProblems(checkDefinition(SCAN_CHECK_ID, []))).toEqual([]);
  });
});

describe("definitionProblems for built-in steps", () => {
  const base = checkDefinition("evidence", ["control_signal.changed"]);
  const [builtin] = base.nodes;

  if (!builtin) throw new Error("no built-in step");

  test("a built-in step has no code, agent, each, tools or inputs", () => {
    const broken: WorkflowDefinition = {
      ...base,
      nodes: [
        {
          ...builtin,
          code: "export default async () => ({})",
          inputs: [{ name: "x", description: "" }],
          tools: [{ kind: "comp", tool: "get_control" }],
        },
      ],
    };

    expect(definitionProblems(broken).map((problem) => problem.path)).toEqual([
      "nodes[0].code",
      "nodes[0].tools",
      "nodes[0].inputs",
    ]);
  });

  test("the builtin kind needs the built-in action, and the action its kind", () => {
    const { builtin: _action, ...plain } = builtin;

    expect(definitionProblems({ ...base, nodes: [plain] })[0]?.path).toBe("nodes[0].kind");
    expect(definitionProblems({ ...base, nodes: [{ ...builtin, kind: "process" }] })[0]?.path).toBe(
      "nodes[0].kind",
    );
  });

  test("added steps run after it: nothing else starts from the trigger or leads into it", () => {
    const added = withSlack(base);

    expect(definitionProblems(added)).toEqual([]);

    const fromTrigger = { ...added, edges: [...base.edges, { from: "trigger", to: "post" }] };

    expect(definitionProblems(fromTrigger).map((problem) => problem.path)).toEqual(["edges[1]"]);

    const moved = {
      ...added,
      edges: [
        { from: "trigger", to: "post" },
        { from: "post", to: "check" },
      ],
    };

    expect(definitionProblems(moved).map((problem) => problem.path)).toEqual([
      "edges[0]",
      "edges[1]",
      "edges",
    ]);
  });

  test("one built-in step at most", () => {
    const twice = {
      ...base,
      nodes: [builtin, { ...builtin, key: "again" }],
      edges: [...base.edges, { from: "trigger", to: "again" }],
    };

    expect(definitionProblems(twice).map((problem) => problem.message)).toContain(
      "A workflow has one built-in step at most.",
    );
  });

  test("a workflow without a built-in step keeps the 20-trigger limit", () => {
    const triggers = Array.from({ length: MAX_TRIGGERS + 1 }, () => ({
      type: "event" as const,
      event: "task.created" as const,
      enabled: true,
    }));

    expect(
      definitionProblems({ ...withSlack(base), nodes: [slack], edges: [], triggers }).map(
        (problem) => problem.path,
      ),
    ).toEqual(["triggers"]);
    expect(definitionProblems({ ...base, triggers })).toEqual([]);
  });
});

describe("lockedProblems", () => {
  const check = preset();

  test("the preset itself, and the preset with added steps, change nothing locked", () => {
    expect(lockedProblems(check.definition, check)).toEqual([]);
    expect(lockedProblems(withSlack(check.definition), check)).toEqual([]);
  });

  test("the built-in step cannot be removed, edited or moved", () => {
    const removed = { ...check.definition, nodes: [slack], edges: [] };

    expect(lockedProblems(removed, check)[0]?.message).toContain("cannot be removed");

    const [builtin] = check.definition.nodes;

    if (!builtin) throw new Error("no built-in step");

    const renamed = { ...check.definition, nodes: [{ ...builtin, name: "Mine" }] };

    expect(lockedProblems(renamed, check)).toEqual([
      { path: "nodes[0]", message: `${LOCKED_MESSAGE} Its built-in step cannot be changed.` },
    ]);

    const moved = {
      ...withSlack(check.definition),
      edges: [
        { from: "trigger", to: "post" },
        { from: "post", to: "check" },
      ],
    };

    expect(lockedProblems(moved, check).map((problem) => problem.path)).toEqual(["edges"]);
  });

  test("triggers and the manual input stay the preset's; their order does not matter", () => {
    const fewer = { ...check.definition, triggers: check.definition.triggers.slice(1) };

    expect(lockedProblems(fewer, check).map((problem) => problem.path)).toEqual(["triggers"]);

    const reordered = { ...check.definition, triggers: check.definition.triggers.toReversed() };

    expect(lockedProblems(reordered, check)).toEqual([]);

    const manual = {
      ...check.definition,
      manual: { input: [], subject: null, dedupe: false },
    };

    expect(lockedProblems(manual, check).map((problem) => problem.path)).toEqual(["manual"]);
  });

  test("a workflow that is not a check cannot have a built-in step", () => {
    expect(lockedProblems(check.definition, null)).toEqual([
      { path: "nodes[0]", message: "Only a system check has a built-in step. Pick another kind." },
    ]);
    expect(lockedProblems({ ...withSlack(check.definition), nodes: [slack] }, null)).toEqual([]);
  });
});

describe("mergeLocked", () => {
  test("takes the new locked parts and keeps the added steps and their edges", () => {
    const old = preset("signals", ["person.added"]);
    const next = preset("signals", SIGNAL_EVENTS);
    const customized = withSlack(old.definition);
    const merged = mergeLocked(customized, next);

    expect(merged.nodes.map((node) => node.key)).toEqual(["check", "post"]);
    expect(merged.edges).toEqual([
      { from: "trigger", to: "check" },
      { from: "check", to: "post" },
    ]);
    expect(merged.triggers).toEqual(next.definition.triggers);
    expect(merged.manual).toBeNull();
    expect(lockedProblems(merged, next)).toEqual([]);
    expect(definitionProblems(merged)).toEqual([]);
  });

  test("an unchanged check becomes the preset", () => {
    const next = preset();

    expect(mergeLocked(preset("signals", ["person.added"]).definition, next)).toEqual(
      next.definition,
    );
  });
});
