import { readPartialJson } from "@crm/ui/patterns/workflow/partial-json";
import type { WorkflowView, WritingCall } from "@crm/ui/patterns/workflow/types";
import { writingSteps } from "@crm/ui/patterns/workflow/writing-steps";
import { Option, Schema } from "effect";
import { type RefCallback, useSyncExternalStore } from "react";

/**
 * The canvas while the `workflows` agent writes (spec 8.4). The agent edits the draft with its
 * `edit_workflow` tool. Each call streams in the chat as an eve tool part; this module turns those
 * parts into `WritingCall`s, keeps them per workflow in a store that components read with
 * `useSyncExternalStore`, and merges them over the saved graph with `writingSteps`.
 *
 * A landed call stays on the canvas until the saved graph shows it. The agent's tool answer
 * carries no txid, so "saved" means: the workflow's detail query was fetched after the call
 * landed. The chat reports its messages through a ref callback, and the canvas settles landed
 * calls through another ref callback with the detail's `dataUpdatedAt`. No effects.
 */

/** The agent's draft tool (apps/agent/agents/workflows/agent/tools/edit_workflow.ts). */
export const EDIT_TOOL = "edit_workflow";

/**
 * The agent's tools that change what the editor's detail shows: the draft (steps, triggers,
 * manual input, name) or its status. Only `edit_workflow` draws on the canvas, but when any of
 * them lands, the detail is fetched again.
 */
export const DRAFT_TOOLS: ReadonlySet<string> = new Set([
  EDIT_TOOL,
  "rename",
  "set_schedule",
  "set_event_trigger",
  "set_manual_input",
  "publish_workflow",
  "pause_workflow",
  "resume_workflow",
]);

/** A JSON object as the call's input holds it: keys in the order they streamed. */
type JsonRecord = { readonly [key: string]: Schema.Json };

const JsonRecordSchema = Schema.Record(Schema.String, Schema.Json);

const isJsonRecord = Schema.is(JsonRecordSchema);

/** The agent's call input (`ops`); `edits` is the older name the canvas reads. */
const EditCall = Schema.Struct({
  ops: Schema.optional(Schema.Array(Schema.Json)),
  edits: Schema.optional(Schema.Array(Schema.Json)),
});

const decodeEditCall = Schema.decodeUnknownOption(EditCall);

/** Fields that hold step code. Their keys stay (the last key streamed names the field); their values never reach the canvas. */
const CODE_FIELDS = new Set(["code", "find", "replace"]);

/** The agent's ops that touch one step; `set_edges` and `rename` draw nothing while they stream. */
const STEP_OPS = new Set([
  "add_step",
  "update_step",
  "edit_step_code",
  "replace_in_step_code",
  "remove_step",
]);

/**
 * One agent op as the flat edit `writingSteps` reads: `{ op, key, after, name, kind, label }`. The
 * agent nests a new step in `node` and a change in `patch`; their keys are lifted in stream
 * order, so the last key is still the field that streams now.
 */
function flatEdit(op: JsonRecord): JsonRecord | null {
  const kind = op.op;

  if (String(kind) !== kind || !STEP_OPS.has(kind)) return null;

  const edit: Record<string, Schema.Json> = {};

  for (const [key, value] of Object.entries(op)) {
    if ((key === "node" || key === "patch") && isJsonRecord(value)) {
      for (const [field, inner] of Object.entries(value))
        edit[field] = CODE_FIELDS.has(field) ? null : inner;

      continue;
    }

    if (key === "op") edit.op = kind === "replace_in_step_code" ? "edit_step_code" : kind;
    else edit[key] = CODE_FIELDS.has(key) ? null : value;
  }

  return edit;
}

/** The call's input so far: parsed from the streamed text, or the whole input once it is in. */
function readCall(part: ToolPartLike) {
  const raw = part.state === "streaming" ? readPartialJson(part.inputText ?? "") : part.input;

  return Option.getOrElse(decodeEditCall(raw), () => ({ ops: undefined, edits: undefined }));
}

/**
 * A call's input as the `{ edits }` text `writingSteps` reads. Code values are dropped here, so
 * step code never reaches the canvas.
 */
export function editsText(call: typeof EditCall.Type): string {
  const edits = (call.ops ?? call.edits ?? []).flatMap((op) => {
    const flat = isJsonRecord(op) ? flatEdit(op) : null;

    return flat ? [flat] : [];
  });

  return JSON.stringify({ edits });
}

/** A refused call answers `{ ok: false, code, message }`; nothing of it was saved. */
const isRefusal = Schema.is(Schema.Struct({ ok: Schema.Literal(false) }));

/** The parts of an eve tool part read here (`EveToolPart` in `eve/client`). */
export interface ToolPartLike {
  readonly type: string;
  readonly callId?: string;
  readonly name?: string;
  readonly state?: string;
  readonly inputText?: string;
  readonly input?: unknown;
  readonly output?: unknown;
}

const WRITTEN_STATES = new Set(["requested", "approval", "running", "blocked"]);

/**
 * One `edit_workflow` tool part as a writing call: `writing` while its input streams, `written`
 * while the tool runs, `landed` once it saved. Null for any other part, and for a call that failed,
 * was refused (`ok: false`), rejected or cancelled: nothing of it was saved.
 */
export function writingCallOf(part: ToolPartLike): WritingCall | null {
  if (part.type !== "tool" || part.name !== EDIT_TOOL || !part.callId) return null;

  const text = () => editsText(readCall(part));

  if (part.state === "streaming") return { id: part.callId, text: text(), state: "writing" };

  if (part.state !== undefined && WRITTEN_STATES.has(part.state))
    return { id: part.callId, text: text(), state: "written" };

  if (part.state === "completed" && !isRefusal(part.output))
    return { id: part.callId, text: text(), state: "landed" };

  return null;
}

/**
 * The ids of the calls of `DRAFT_TOOLS` that saved: completed, and not refused. Each one changed
 * the saved detail.
 */
export function savedDraftCalls(
  messages: readonly { readonly parts: readonly ToolPartLike[] }[],
): string[] {
  return messages.flatMap((message) =>
    message.parts.flatMap((part) =>
      part.type === "tool" &&
      part.callId &&
      part.name !== undefined &&
      DRAFT_TOOLS.has(part.name) &&
      part.state === "completed" &&
      !isRefusal(part.output)
        ? [part.callId]
        : [],
    ),
  );
}

/** The writing calls in a chat's messages, oldest first. */
export function writingCalls(
  messages: readonly { readonly parts: readonly ToolPartLike[] }[],
): WritingCall[] {
  return messages.flatMap((message) =>
    message.parts.flatMap((part) => {
      const call = writingCallOf(part);

      return call ? [call] : [];
    }),
  );
}

const callsKey = (calls: readonly WritingCall[]) =>
  calls.map((call) => `${call.id}\u0000${call.state}\u0000${call.text}`).join("\u0001");

interface WorkflowWriting {
  /** The shown calls: the chat's calls without the settled ones. */
  calls: readonly WritingCall[];
  key: string;
  /** When each call was first seen landed. */
  readonly landedAt: Map<string, number>;
  /** Landed calls the saved graph already shows. */
  readonly settled: Set<string>;
  /** Saved calls of `DRAFT_TOOLS` already reported, so each refetches the detail once. */
  readonly saved: Set<string>;
}

const EMPTY: readonly WritingCall[] = [];

export interface WritingStoreDeps {
  readonly now: () => number;
}

/** The writing calls of each open workflow. One store per app; tests make their own. */
export function createWritingStore(deps: WritingStoreDeps) {
  const workflows = new Map<string, WorkflowWriting>();
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const shown = (state: WorkflowWriting, calls: readonly WritingCall[]) => {
    const next = calls.filter((call) => !state.settled.has(call.id));
    const key = callsKey(next);

    if (key === state.key) return false;

    state.calls = next.length === 0 ? EMPTY : next;
    state.key = key;

    return true;
  };

  /**
   * Takes the chat's latest messages. Calls that had already landed when the workflow was first
   * reported are history: the saved graph shows them. Returns true when a call of `DRAFT_TOOLS`
   * saved since the last report, so the caller refetches the saved detail.
   */
  function report(
    workflowId: string,
    messages: readonly { readonly parts: readonly ToolPartLike[] }[],
  ): boolean {
    const calls = writingCalls(messages);
    const saved = savedDraftCalls(messages);
    let state = workflows.get(workflowId);

    if (!state) {
      state = {
        calls: EMPTY,
        key: "",
        landedAt: new Map(),
        settled: new Set(),
        saved: new Set(saved),
      };

      for (const call of calls) if (call.state === "landed") state.settled.add(call.id);

      workflows.set(workflowId, state);
    }

    let landed = false;

    for (const id of saved) {
      if (state.saved.has(id)) continue;

      state.saved.add(id);
      landed = true;
    }

    for (const call of calls) {
      if (call.state !== "landed" || state.settled.has(call.id) || state.landedAt.has(call.id))
        continue;

      state.landedAt.set(call.id, deps.now());
    }

    if (shown(state, calls)) notify();

    return landed;
  }

  /**
   * The saved graph was fetched at `savedAt` (a query's `dataUpdatedAt`): every call that landed
   * before then is in it, and leaves the canvas.
   */
  function settle(workflowId: string, savedAt: number) {
    const state = workflows.get(workflowId);

    if (!state) return;

    let changed = false;

    for (const [id, at] of state.landedAt) {
      if (at >= savedAt || state.settled.has(id)) continue;

      state.settled.add(id);
      changed = true;
    }

    if (changed && shown(state, state.calls)) notify();
  }

  return {
    report,
    settle,

    /** The calls the canvas draws for a workflow. The same array until they change. */
    calls: (workflowId: string): readonly WritingCall[] =>
      workflows.get(workflowId)?.calls ?? EMPTY,

    /** Drops a workflow's calls, such as when its editor closes. */
    forget(workflowId: string) {
      if (workflows.delete(workflowId)) notify();
    },

    subscribe(listener: () => void) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    /**
     * For the chat pane: `ref={writing.reportRef(id, agent.messages, refetchDetail)}` on any
     * element that renders with the messages. It reports on commit; `onLanded` runs when a call
     * of `DRAFT_TOOLS` saved, to refetch the workflow's detail (`workflowKeys.detail`).
     */
    reportRef(
      workflowId: string,
      messages: readonly { readonly parts: readonly ToolPartLike[] }[],
      onLanded?: () => void,
    ): RefCallback<Element> {
      return (node) => {
        if (node && report(workflowId, messages)) onLanded?.();
      };
    },

    /**
     * For the canvas: `ref={writing.settleRef(id, detail.dataUpdatedAt)}`. On commit, calls that
     * landed before the detail was fetched leave the canvas.
     */
    settleRef(workflowId: string, savedAt: number): RefCallback<Element> {
      return (node) => {
        if (node) settle(workflowId, savedAt);
      };
    },
  };
}

export type WritingStore = ReturnType<typeof createWritingStore>;

/** The app's writing store. */
export const writingStore = createWritingStore({ now: Date.now });

/** The writing calls of one workflow, live. */
export function useWritingCalls(
  workflowId: string,
  store: WritingStore = writingStore,
): readonly WritingCall[] {
  return useSyncExternalStore(
    store.subscribe,
    () => store.calls(workflowId),
    () => EMPTY,
  );
}

/** The saved graph with the agent's writing over it: what the canvas draws. */
export function useWritingView(
  workflowId: string,
  saved: WorkflowView,
  store: WritingStore = writingStore,
): WorkflowView {
  const calls = useWritingCalls(workflowId, store);

  return calls.length === 0 ? saved : writingSteps(saved, calls);
}
