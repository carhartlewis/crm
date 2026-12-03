import { readPartialJson } from "@comp/ui/patterns/workflow/partial-json";
import type { WorkflowView, WritingCall } from "@comp/ui/patterns/workflow/types";
import { writingSteps } from "@comp/ui/patterns/workflow/writing-steps";
import { Option, Schema } from "effect";
import { type RefCallback, useSyncExternalStore } from "react";

/**
 * The canvas while the `workflows` agent writes (spec 8.4). The agent edits the draft with its
 * `edit_workflow` tool. Each call streams in the chat as an eve tool part; this module turns those
 * parts into `WritingCall`s, keeps them per workflow in a store that components read with
 * `useSyncExternalStore`, and merges them over the saved graph with `writingSteps`.
 *
 * A landed call stays on the canvas until the synced draft shows it (ADR 0042). Every draft write
 * bumps the workflow row's `draft_revision`, so "shows it" means: the synced revision has passed
 * the one the canvas had before the call saved. The chat reports its messages through a ref
 * callback, and the canvas reports the synced revision through another. No effects, no refetch.
 */

/** The agent's draft tool (apps/agent/agents/workflows/agent/tools/edit_workflow.ts). */
export const EDIT_TOOL = "edit_workflow";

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
  /** The synced draft revision the canvas last reported; undefined before its first report. */
  revision: number | undefined;
  /** Calls seen writing or running that have not landed yet. */
  readonly pending: Set<string>;
  /**
   * Landed calls still on the canvas, in the order they landed, each with the revision its save
   * makes: the call leaves once the synced revision reaches it. Undefined until the canvas reports
   * a revision.
   */
  readonly landed: Map<string, number | undefined>;
  /** The revision the next call to land will make. */
  next: number | undefined;
  /** Landed calls the synced draft already shows. */
  readonly settled: Set<string>;
  /**
   * The calls on screen were already in flight when the editor opened: the row it loaded may hold
   * their saves already, so they count from the synced revision itself, not the one after it.
   */
  inFlightAtOpen: boolean;
}

const EMPTY: readonly WritingCall[] = [];

/** Whether the synced draft holds a landed call's save: the revision reached the one it makes. */
export function revisionShows(makes: number | undefined, revision: number | undefined) {
  return makes !== undefined && revision !== undefined && revision >= makes;
}

/**
 * The writing calls of each open workflow. One store per app; tests make their own.
 *
 * Each saved `edit_workflow` call is one draft write, which bumps `draft_revision` by one, and
 * the agent's calls save one after another. So when the first of a run of calls shows up, the
 * next save makes the synced revision plus one, and each call that lands takes the next number.
 * A write by anyone else only moves the revision sooner, so a call can leave the canvas a moment
 * early but never stays on it. Calls already in flight when the editor opens count from the
 * loaded revision itself, since that row may already hold their saves.
 */
export function createWritingStore() {
  const workflows = new Map<string, WorkflowWriting>();
  const listeners = new Set<() => void>();

  /** The chat's calls as last reported, to settle against a new revision. */
  const reported = new Map<string, readonly WritingCall[]>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const stateOf = (workflowId: string) => {
    let state = workflows.get(workflowId);

    if (!state) {
      state = {
        calls: EMPTY,
        key: "",
        revision: undefined,
        pending: new Set(),
        landed: new Map(),
        next: undefined,
        settled: new Set(),
        inFlightAtOpen: false,
      };
      workflows.set(workflowId, state);
    }

    return state;
  };

  const idle = (state: WorkflowWriting) => state.pending.size === 0 && state.landed.size === 0;

  /** The revision the first save of a run of calls makes, from the synced `revision`. */
  const firstSave = (state: WorkflowWriting, revision: number) =>
    state.inFlightAtOpen ? revision : revision + 1;

  /** Settles the landed calls the synced revision holds. True when one settled. */
  const settleLanded = (state: WorkflowWriting) => {
    let changed = false;

    for (const [id, makes] of state.landed) {
      if (!revisionShows(makes, state.revision)) continue;

      state.landed.delete(id);
      state.settled.add(id);
      changed = true;
    }

    return changed;
  };

  const shown = (state: WorkflowWriting, calls: readonly WritingCall[]) => {
    const next = calls.filter((call) => !state.settled.has(call.id));
    const key = callsKey(next);

    if (key === state.key) return false;

    state.calls = next.length === 0 ? EMPTY : next;
    state.key = key;

    return true;
  };

  /** A call lands: it takes the revision the next save makes. */
  const land = (state: WorkflowWriting, id: string) => {
    state.landed.set(id, state.next);

    if (state.next !== undefined) state.next += 1;
  };

  /**
   * Takes the chat's latest messages. Calls that had already landed when the workflow was first
   * reported are history: the synced draft shows them. A call first seen already landed (the
   * stream skipped its running state) may have synced already, so it counts from the current
   * revision: at worst it leaves the canvas a moment before the row shows it, never stays.
   */
  function report(
    workflowId: string,
    messages: readonly { readonly parts: readonly ToolPartLike[] }[],
  ) {
    const calls = writingCalls(messages);
    const first = !reported.has(workflowId);
    const state = stateOf(workflowId);
    const revision = state.revision;

    reported.set(workflowId, calls);

    // A call that was refused or failed leaves the chat's calls: it saved nothing.
    const ids = new Set(calls.map((call) => call.id));

    for (const id of state.pending) if (!ids.has(id)) state.pending.delete(id);

    for (const id of state.landed.keys()) if (!ids.has(id)) state.landed.delete(id);

    for (const call of calls) {
      if (state.settled.has(call.id) || state.landed.has(call.id)) continue;

      if (call.state !== "landed") {
        if (state.pending.has(call.id)) continue;

        if (idle(state)) {
          state.inFlightAtOpen = first;
          state.next = revision === undefined ? undefined : firstSave(state, revision);
        }

        state.pending.add(call.id);

        continue;
      }

      if (first) {
        state.settled.add(call.id);

        continue;
      }

      if (!state.pending.delete(call.id) && idle(state)) state.next = revision;

      land(state, call.id);
    }

    const settled = settleLanded(state);

    if (shown(state, calls) || settled) notify();
  }

  /**
   * The canvas shows the synced draft at `revision` (`draft_revision`): landed calls whose save
   * it holds leave the canvas. Calls seen before the first revision count from this one.
   */
  function settle(workflowId: string, revision: number) {
    const state = stateOf(workflowId);

    if (state.revision === revision) return;

    state.revision = revision;

    if (state.next === undefined && !idle(state)) {
      state.next = firstSave(state, revision);

      for (const [id, makes] of state.landed) if (makes === undefined) land(state, id);
    }

    if (settleLanded(state) && shown(state, reported.get(workflowId) ?? state.calls)) notify();
  }

  return {
    report,
    settle,

    /** The calls the canvas draws for a workflow. The same array until they change. */
    calls: (workflowId: string): readonly WritingCall[] =>
      workflows.get(workflowId)?.calls ?? EMPTY,

    /** Drops a workflow's calls, such as when its editor closes. */
    forget(workflowId: string) {
      reported.delete(workflowId);

      if (workflows.delete(workflowId)) notify();
    },

    subscribe(listener: () => void) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    /**
     * For the chat pane: `ref={writing.reportRef(id, agent.messages)}` on any element that
     * renders with the messages. It reports on commit.
     */
    reportRef(
      workflowId: string,
      messages: readonly { readonly parts: readonly ToolPartLike[] }[],
    ): RefCallback<Element> {
      return (node) => {
        if (node) report(workflowId, messages);
      };
    },

    /**
     * For the canvas: `ref={writing.settleRef(id, workflow.draft_revision)}`. On commit, landed
     * calls that the synced revision holds leave the canvas.
     */
    settleRef(workflowId: string, revision: number): RefCallback<Element> {
      return (node) => {
        if (node) settle(workflowId, revision);
      };
    },
  };
}

export type WritingStore = ReturnType<typeof createWritingStore>;

/** The app's writing store. */
export const writingStore = createWritingStore();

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
