import { z } from "zod";
import { readPartialJson } from "./partial-json";
import {
  AUTHORED_STEP_KINDS,
  type StepKind,
  type StepWriting,
  TRIGGER_ID,
  type WorkflowEdgeView,
  type WorkflowStepView,
  type WorkflowView,
  type WritingCall,
} from "./types";

// Ported from comp-neo (packages/ui/src/patterns/workflow-editor/writing-steps.ts
// and writing-input.ts). The canvas while the agent writes. An `edit_workflow`
// call streams its edits one after another:
// `{ edits: [{ op, key, after, name, kind, label, ..., code }] }`. A step takes
// its place on the canvas as soon as its key and its edges in have arrived,
// before its name and code, and carries `writing` until the call lands. Only
// the fields a card shows are read. Code is never read here, so it can never
// reach the canvas. The card has the step's key as its ID, so the saved step
// replaces it with no second reveal.

const OPS = ["add_step", "update_step", "edit_step_code", "remove_step"] as const;

type EditOp = (typeof OPS)[number];

/** What has arrived of one edit. Every field is optional: the stream may not have reached it. */
export type StreamedEdit = {
  op?: EditOp;
  key?: string;
  /** The steps (or `trigger`) this step waits for. */
  after?: string[];
  name?: string;
  kind?: StepKind;
  label?: string;
  /** The field of this edit the stream wrote last, such as `name`. */
  field?: string;
};

const text = z.string().optional().catch(undefined);

/** An edge into a step: a key, or `{ from }`. */
const edge = z.union([
  z.string(),
  z.looseObject({ from: z.string() }).transform((value) => value.from),
]);

const streamedEdit = z.object({
  op: z.enum(OPS).optional().catch(undefined),
  key: text,
  after: z.array(edge).optional().catch(undefined),
  name: text,
  kind: z.enum(AUTHORED_STEP_KINDS).optional().catch(undefined),
  label: text,
});

const editsCall = z.object({
  edits: z.array(z.record(z.string(), z.json())).optional().catch(undefined),
});

/** The edits of the call so far, read from the raw input text that has arrived. */
export function readEditsCall(input: string): StreamedEdit[] {
  const read = editsCall.safeParse(readPartialJson(input));
  const edits = read.success ? (read.data.edits ?? []) : [];

  return edits.map((raw) =>
    Object.assign(streamedEdit.parse(raw), { field: Object.keys(raw).at(-1) }),
  );
}

/** Whether the edit's key, and for the last edit of a streaming call its edges, are whole. */
function placed(edit: StreamedEdit, last: boolean, call: WritingCall): boolean {
  if (edit.key === undefined) return false;

  if (call.state !== "writing" || !last) return true;

  return edit.field !== undefined && edit.field !== "key" && edit.field !== "after";
}

function card(edit: StreamedEdit, key: string, writing: StepWriting): WorkflowStepView {
  const kind = edit.kind ?? "process";

  return {
    key,
    name: edit.name ?? "",
    label: edit.label ?? "",
    kind,
    each: null,
    inputs: [],
    outputs: [],
    grants: [],
    agent: null,
    hasCode: kind !== "agent",
    writing,
  };
}

/**
 * The view with the cards the agent writes now: a new card for a step being
 * added, `writing` on a step being changed. Calls apply oldest first. A call
 * that was refused or failed is not in `calls`.
 */
export function writingSteps(saved: WorkflowView, calls: readonly WritingCall[]): WorkflowView {
  let nodes = [...saved.nodes];
  let edgeList: WorkflowEdgeView[] = [...saved.edges];

  const addCard = (edit: StreamedEdit, key: string, writing: StepWriting) => {
    const known = new Set([TRIGGER_ID, ...nodes.map((node) => node.key)]);
    const from = [...new Set(edit.after ?? [])].filter((source) => known.has(source));

    nodes = [...nodes, card(edit, key, writing)];
    edgeList = [...edgeList, ...from.map((source) => ({ from: source, to: key }))];
  };

  for (const call of calls) {
    const edits = readEditsCall(call.text);
    const added = new Set<string>();

    for (const [index, edit] of edits.entries()) {
      const key = edit.key;
      const last = index === edits.length - 1;

      if (!key || !placed(edit, last, call)) continue;

      const at = nodes.findIndex((node) => node.key === key);
      const field = call.state === "writing" && last ? edit.field : undefined;

      if (call.state === "landed") {
        // The saved step is not read yet: the card holds its place, plain.
        if (edit.op === "add_step" && at === -1) {
          addCard(edit, key, { phase: "settling" });
          added.add(key);
        }

        if (edit.op === "remove_step" && nodes[at]?.writing) {
          nodes = nodes.filter((node) => node.key !== key);
          edgeList = edgeList.filter((item) => item.from !== key && item.to !== key);
        }

        continue;
      }

      if (edit.op === "add_step" && at === -1) {
        addCard(edit, key, { phase: "adding", field });
        added.add(key);

        continue;
      }

      if (edit.op === undefined || at === -1 || added.has(key)) continue;

      // A built-in step is locked (ADR 0057): the API refuses an edit to it, so it never shows one.
      if (nodes[at]?.kind === "builtin") continue;

      nodes = nodes.map((node, place) =>
        place === at ? { ...node, writing: { phase: "editing", field } } : node,
      );
    }
  }

  return { ...saved, nodes, edges: edgeList };
}

/** The keys that are new against the keys already shown, in layout `order` (spec 8.4). */
export function newKeys(shown: ReadonlySet<string>, order: readonly string[]): string[] {
  return order.filter((key) => key !== TRIGGER_ID && !shown.has(key));
}

/** The CSS delay of the i-th new node: at most four delay groups, 100ms apart. */
export function revealDelay(index: number): string {
  return `${Math.min(index, 3) * 100}ms`;
}
