import { describe, expect, test } from "bun:test";
import {
  decodeDefinition,
  definitionProblems,
  MAX_CODE_BYTES,
  MAX_NODES,
  publishProblems,
  type WorkflowDefinition,
  type WorkflowNode,
} from "./definition.ts";
import { WHAT_CHANGED_MAX, whatChangedProblem } from "./rules.ts";

const CODE = "export default async function () { return {}; }";

function step(key: string, patch: Partial<WorkflowNode> = {}): WorkflowNode {
  return {
    key,
    name: `Step ${key}`,
    label: "",
    kind: "process",
    inputs: [],
    outputs: [],
    tools: [],
    code: CODE,
    agent: null,
    each: null,
    ...patch,
  };
}

function definition(patch: Partial<WorkflowDefinition> = {}): WorkflowDefinition {
  return {
    nodes: [step("a")],
    edges: [{ from: "trigger", to: "a" }],
    triggers: [{ type: "event", event: "company.created", enabled: true }],
    manual: null,
    ...patch,
  };
}

const messages = (problems: readonly { message: string }[]) =>
  problems.map((problem) => problem.message);

describe("decodeDefinition", () => {
  test("accepts a valid definition", () => {
    const decoded = decodeDefinition(definition());

    expect(decoded.ok).toBe(true);
  });

  test("reports shape errors with readable paths", () => {
    const decoded = decodeDefinition({
      nodes: [{ ...step("Bad Key"), kind: "teleport" }],
      edges: [],
      triggers: [],
      manual: null,
    });

    expect(decoded.ok).toBe(false);

    if (decoded.ok) return;

    const paths = decoded.problems.map((problem) => problem.path);

    expect(paths).toContain("nodes[0].key");
    expect(paths).toContain("nodes[0].kind");
  });

  test("caps the number of steps", () => {
    const nodes = Array.from({ length: MAX_NODES + 1 }, (_, index) => step(`s${index}`));
    const decoded = decodeDefinition(definition({ nodes, edges: [] }));

    expect(decoded.ok).toBe(false);
  });

  test("runs the structural check after the shape check", () => {
    const decoded = decodeDefinition(definition({ nodes: [step("a"), step("a")] }));

    expect(decoded.ok).toBe(false);

    if (!decoded.ok) expect(messages(decoded.problems)[0]).toContain("is used twice");
  });
});

describe("definitionProblems", () => {
  test("finds duplicate keys and a step called trigger", () => {
    const problems = definitionProblems(
      definition({ nodes: [step("a"), step("a"), step("trigger")] }),
    );

    expect(messages(problems)).toEqual([
      'Each step needs its own key. "a" is used twice.',
      "A step cannot be called trigger.",
    ]);
  });

  test("finds edges with unknown ends, self edges and repeated edges", () => {
    const problems = definitionProblems(
      definition({
        edges: [
          { from: "trigger", to: "a" },
          { from: "ghost", to: "a" },
          { from: "a", to: "nowhere" },
          { from: "a", to: "a" },
          { from: "trigger", to: "a" },
        ],
      }),
    );

    expect(problems.map((problem) => problem.path)).toEqual([
      "edges[1].from",
      "edges[2].to",
      "edges[3].to",
      "edges[4]",
      "edges",
    ]);
  });

  test("finds cycles and names the steps in them", () => {
    const problems = definitionProblems(
      definition({
        nodes: [step("a"), step("b"), step("c")],
        edges: [
          { from: "trigger", to: "a" },
          { from: "a", to: "b" },
          { from: "b", to: "c" },
          { from: "c", to: "b" },
        ],
      }),
    );

    expect(messages(problems)).toEqual(['The edges loop back on themselves through "b", "c".']);
  });

  test("checks agent steps", () => {
    const agent = {
      skill: "research-company",
      task: "Research it.",
      returns: [{ name: "outcome", type: "string" as const, description: "" }],
      permissionMode: "auto" as const,
    };

    const problems = definitionProblems(
      definition({
        nodes: [
          step("no_config", { kind: "agent", code: null }),
          step("with_code", { kind: "agent", agent }),
          step("wrong_kind", { kind: "process", code: null, agent }),
          step("bad_output", {
            kind: "agent",
            code: null,
            agent: { ...agent, timeout: "3h" },
            outputs: [{ name: "summary", description: "" }],
          }),
        ],
        edges: [],
      }),
    );

    expect(messages(problems)).toEqual([
      "An agent step needs its agent settings: a skill, a task and returns.",
      "An agent step has no code.",
      "A step with agent settings is an agent step.",
      '"summary" is not one of this agent step\'s returns.',
      "An agent step can run for 2 hours at most.",
    ]);
  });

  test("checks each.from, each outputs and reserved inputs", () => {
    const problems = definitionProblems(
      definition({
        nodes: [
          step("a", {
            inputs: [
              { name: "ids", description: "" },
              { name: "event", description: "" },
            ],
            outputs: [{ name: "ids_out", description: "" }],
            each: { from: "missing", batch: 10, maxItems: 100, failWhen: "all" },
          }),
        ],
      }),
    );

    expect(messages(problems)).toEqual([
      '"event" is set by the engine. Read it from inputs.event without a port.',
      'An each step outputs results, succeeded, failed, total, not "ids_out".',
      '"missing" is not an input of this step.',
    ]);
  });

  test("caps the code of one step at 64 KB", () => {
    const problems = definitionProblems(
      definition({ nodes: [step("a", { code: "x".repeat(MAX_CODE_BYTES + 1) })] }),
    );

    expect(messages(problems)).toEqual(["A step's code can be 64 KB at most."]);
  });

  test("finds an input that two steps feed", () => {
    const problems = definitionProblems(
      definition({
        nodes: [
          step("a", { outputs: [{ name: "id", description: "" }] }),
          step("b", { outputs: [{ name: "id", description: "" }] }),
          step("c", { inputs: [{ name: "id", description: "" }] }),
        ],
        edges: [
          { from: "trigger", to: "a" },
          { from: "trigger", to: "b" },
          { from: "a", to: "c" },
          { from: "b", to: "c" },
        ],
      }),
    );

    expect(messages(problems)).toEqual(['More than one step feeds "id": "a" and "b".']);
  });

  test("checks the manual subject names a manual input", () => {
    const problems = definitionProblems(
      definition({
        manual: {
          input: [{ name: "field_id", type: "string", description: "", required: true }],
          subject: { kind: "field", from: "record_id" },
          dedupe: true,
        },
      }),
    );

    expect(messages(problems)).toEqual(['"record_id" is not a manual input.']);
  });
});

describe("publishProblems", () => {
  test("a complete definition can publish", () => {
    expect(publishProblems(definition())).toEqual([]);
  });

  test("publish needs an enabled trigger or a manual input", () => {
    const disabled = definition({
      triggers: [{ type: "event", event: "company.created", enabled: false }],
    });

    expect(messages(publishProblems(disabled))).toEqual([
      "Add a trigger, or a manual input, so the workflow can start.",
    ]);

    const manual = { ...disabled, manual: { input: [], subject: null, dedupe: false } };

    expect(publishProblems(manual)).toEqual([]);
  });

  test("publish needs code, reachable steps and fed inputs", () => {
    const problems = publishProblems(
      definition({
        nodes: [
          step("a", { code: null }),
          step("b", { inputs: [{ name: "company_id", description: "" }] }),
        ],
        edges: [{ from: "trigger", to: "a" }],
      }),
    );

    expect(messages(problems)).toEqual([
      '"a" has no code yet.',
      '"b" is not reachable from the trigger.',
      'No step before "b" outputs "company_id".',
    ]);
  });

  test("an empty workflow cannot publish", () => {
    expect(messages(publishProblems(definition({ nodes: [], edges: [] })))).toEqual([
      "Add at least one step.",
    ]);
  });
});

describe("whatChangedProblem", () => {
  test("allows 280 characters and refuses more", () => {
    expect(whatChangedProblem("a".repeat(WHAT_CHANGED_MAX))).toBeNull();
    expect(whatChangedProblem("a".repeat(WHAT_CHANGED_MAX + 1))).toBe(
      "Keep the note to 280 characters or fewer.",
    );
  });

  test("counts characters, not UTF-16 units", () => {
    expect(whatChangedProblem("😀".repeat(WHAT_CHANGED_MAX))).toBeNull();
  });
});
