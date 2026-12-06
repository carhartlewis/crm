import type { WorkflowGraph } from "@comp/core/api";
import {
  decodeDefinition,
  type Problem,
  publishProblems,
  TRIGGER_KEY,
  type WorkflowDefinition,
} from "@comp/workflows/definition";
import type { JsonObject, JsonValue } from "@comp/workflows/json";
import { Result, Schema } from "effect";
import { toLf } from "./drafts/compare.ts";
import { workflowNameProblem } from "./drafts/names.ts";

export {
  type Comparison,
  compareDefinitions,
  draftVersionOf,
  lineDiff,
  sameDefinition,
  type StepComparison,
} from "./drafts/compare.ts";

export {
  UNTITLED_WORKFLOW,
  WORKFLOW_DESCRIPTION_MAX,
  WORKFLOW_NAME_MAX,
  workflowDescriptionProblem,
  workflowNameProblem,
} from "./drafts/names.ts";

/**
 * The draft as the editor and the `workflows` agent change it (spec 6, 8), without a database:
 * the agent's edit operations, the graph without code, the compare diff and the name rules. The
 * `Workflows` service runs these inside the draft's row lock. Operations apply in order, each to
 * the result of the ones before; the whole definition is then checked once, so a refused call
 * saves nothing.
 */

/** A draft that nobody has written yet. */
export const EMPTY_DEFINITION: WorkflowDefinition = {
  nodes: [],
  edges: [],
  triggers: [],
  manual: null,
};

/** The most operations in one agent call. */
export const MAX_DRAFT_OPS = 50;

const Key = Schema.String.check(Schema.isMaxLength(64));

/** One edit of the draft (the agent-facing contract's `DraftOp`). */
export const DraftOp = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("add_step"),
    node: Schema.JsonObject,
    /** The steps it waits for: one edge from each. */
    after: Schema.optional(Schema.Array(Key)),
  }),
  Schema.Struct({ op: Schema.Literal("update_step"), key: Key, patch: Schema.JsonObject }),
  Schema.Struct({ op: Schema.Literal("edit_step_code"), key: Key, code: Schema.String }),
  Schema.Struct({
    op: Schema.Literal("replace_in_step_code"),
    key: Key,
    find: Schema.String.check(Schema.isMinLength(1)),
    replace: Schema.String,
  }),
  Schema.Struct({ op: Schema.Literal("remove_step"), key: Key }),
  Schema.Struct({
    op: Schema.Literal("set_edges"),
    edges: Schema.Array(Schema.Struct({ from: Key, to: Key })),
  }),
  Schema.Struct({
    op: Schema.Literal("rename"),
    name: Schema.String,
    description: Schema.optional(Schema.String),
  }),
  Schema.Struct({ op: Schema.Literal("set_triggers"), triggers: Schema.Array(Schema.Json) }),
  Schema.Struct({ op: Schema.Literal("set_manual"), manual: Schema.NullOr(Schema.Json) }),
]);

export type DraftOp = typeof DraftOp.Type;

export const DraftOps = Schema.Struct({
  ops: Schema.Array(DraftOp).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_DRAFT_OPS)),
});

/** What a set of operations made: the checked draft, a rename, and a label for the checkpoint. */
export type DraftEdit =
  | {
      readonly ok: true;
      readonly definition: WorkflowDefinition;
      readonly rename: { readonly name: string; readonly description?: string } | null;
      readonly label: string;
    }
  | { readonly ok: false; readonly problems: readonly Problem[] };

/** A stored draft, or the empty draft when there is none or it no longer reads. */
export function draftOf(stored: JsonValue | null): WorkflowDefinition {
  if (stored === null) return EMPTY_DEFINITION;

  const decoded = decodeDefinition(stored);

  return decoded.ok ? decoded.definition : EMPTY_DEFINITION;
}

/** A plain, writable JSON copy of a definition to change in place. */
type Working = {
  nodes: Record<string, JsonValue>[];
  edges: { from: string; to: string }[];
  triggers: JsonValue[];
  manual: JsonValue;
};

function workingCopy(definition: WorkflowDefinition): Working {
  const json: Working = JSON.parse(JSON.stringify(definition));

  return json;
}

/** A new step's fields with what it leaves out filled in: a process step with no ports. */
function newNode(node: JsonObject) {
  return {
    label: "",
    kind: node["agent"] !== undefined && node["agent"] !== null ? "agent" : "process",
    inputs: [],
    outputs: [],
    tools: [],
    code: null,
    agent: null,
    each: null,
    ...node,
  };
}

const keyOf = (node: Record<string, JsonValue>) => String(node["key"] ?? "");

/** How often `find` occurs in `code`, line endings aside. */
function occurrences(code: string, find: string) {
  const haystack = toLf(code);
  const needle = toLf(find);
  let count = 0;

  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1))
    count += 1;

  return count;
}

/** Applies one operation in place; a sentence is why it was refused. */
function applyOne(
  draft: Working,
  op: DraftOp,
  index: number,
  renames: { name: string; description?: string }[],
): string | null {
  const at = (key: string) => draft.nodes.findIndex((node) => keyOf(node) === key);

  switch (op.op) {
    case "add_step": {
      const key = String(op.node["key"] ?? "");

      if (key === TRIGGER_KEY) return `ops[${index}]: a step cannot be called ${TRIGGER_KEY}.`;

      if (at(key) !== -1)
        return `ops[${index}]: a step "${key}" already exists. Change it with update_step.`;

      draft.nodes.push(newNode(op.node));

      for (const from of op.after ?? []) draft.edges.push({ from, to: key });

      return null;
    }

    case "update_step": {
      const position = at(op.key);
      const node = draft.nodes[position];

      if (!node) return `ops[${index}]: there is no step "${op.key}".`;

      if (op.patch["key"] !== undefined && op.patch["key"] !== op.key)
        return `ops[${index}]: a step's key does not change. Remove it and add a new step.`;

      draft.nodes[position] = { ...node, ...op.patch, key: op.key };

      return null;
    }

    case "edit_step_code": {
      const node = draft.nodes[at(op.key)];

      if (!node) return `ops[${index}]: there is no step "${op.key}".`;

      node["code"] = op.code;

      return null;
    }

    case "replace_in_step_code": {
      const node = draft.nodes[at(op.key)];

      if (!node) return `ops[${index}]: there is no step "${op.key}".`;

      const code = node["code"];

      if (code === null || code === undefined || String(code) !== code)
        return `ops[${index}]: "${op.key}" has no code to change. Write it with edit_step_code.`;

      const found = occurrences(code, op.find);

      if (found === 0)
        return `ops[${index}]: the text to find is not in "${op.key}"'s code. It must match exactly, including indentation; read the step again.`;

      if (found > 1)
        return `ops[${index}]: the text to find occurs ${found} times in "${op.key}"'s code. Add the lines around it so it matches once.`;

      const [before = "", after = ""] = toLf(code).split(toLf(op.find));

      node["code"] = `${before}${toLf(op.replace)}${after}`;

      return null;
    }

    case "remove_step": {
      const position = at(op.key);

      if (position === -1) return `ops[${index}]: there is no step "${op.key}".`;

      draft.nodes.splice(position, 1);
      draft.edges = draft.edges.filter((edge) => edge.from !== op.key && edge.to !== op.key);

      return null;
    }

    case "set_edges":
      draft.edges = op.edges.map((edge) => ({ from: edge.from, to: edge.to }));

      return null;
    case "rename":
      renames.push(
        op.description === undefined
          ? { name: op.name }
          : { name: op.name, description: op.description },
      );

      return null;
    case "set_triggers":
      draft.triggers = [...op.triggers];

      return null;
    case "set_manual":
      draft.manual = op.manual;

      return null;
  }
}

/** A few words for the undo checkpoint: what the call did. */
function labelOf(ops: readonly DraftOp[]): string {
  const words = ops.map((op) => {
    switch (op.op) {
      case "add_step":
        return `added ${String(op.node["key"] ?? "a step")}`;
      case "update_step":
        return `changed ${op.key}`;
      case "edit_step_code":
      case "replace_in_step_code":
        return `edited ${op.key}'s code`;
      case "remove_step":
        return `removed ${op.key}`;
      case "set_edges":
        return "set the edges";
      case "rename":
        return "renamed";
      case "set_triggers":
        return "set the triggers";
      case "set_manual":
        return "set the manual input";
    }
  });

  const text = [...new Set(words)].join(", ");
  const label = text.charAt(0).toUpperCase() + text.slice(1);

  return label.length > 200 ? `${label.slice(0, 199)}…` : label;
}

/** Applies the agent's operations to the draft and checks the result once. */
export function applyDraftOps(current: WorkflowDefinition, ops: readonly DraftOp[]): DraftEdit {
  const draft = workingCopy(current);
  const renames: { name: string; description?: string }[] = [];
  const refused: Problem[] = [];

  for (const [index, op] of ops.entries()) {
    const problem = applyOne(draft, op, index, renames);

    if (problem) refused.push({ path: `ops[${index}]`, message: problem });
  }

  if (refused.length > 0) return { ok: false, problems: refused };

  const decoded = decodeDefinition(draft);

  if (!decoded.ok) return { ok: false, problems: decoded.problems };

  const rename = renames.at(-1) ?? null;

  if (rename) {
    const name = workflowNameProblem(rename.name);

    if (name) return { ok: false, problems: [{ path: "name", message: name }] };
  }

  return { ok: true, definition: decoded.definition, rename, label: labelOf(ops) };
}

/** A definition without step code, as the editor and the agent's `get_workflow` read it. */
export function graphOf(definition: WorkflowDefinition): WorkflowGraph {
  return {
    nodes: definition.nodes.map(({ code, ...node }) => ({
      ...node,
      tools: node.tools.map((grant) => ({ ...grant })),
      hasCode: code !== null && code.trim() !== "",
    })),
    edges: definition.edges.map((edge) => ({ ...edge })),
    triggers: definition.triggers.map((trigger) => ({ ...trigger })),
    manual: definition.manual,
  };
}

/** What must be fixed before publishing, for the editor and the agent. */
export function draftProblems(definition: WorkflowDefinition): readonly Problem[] {
  return publishProblems(definition);
}

/** Decodes the agent's draft call body; null when it does not have the contract's shape. */
export const decodeDraftOps = (body: JsonValue | null) => {
  const decoded = Schema.decodeUnknownResult(DraftOps)(body);

  return Result.isSuccess(decoded) ? decoded.success.ops : null;
};
