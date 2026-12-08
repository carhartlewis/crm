/**
 * What a reader of a shared chat gets of its eve events (ADR 0066). The conversation stays: what
 * the starter sent, the agent's text and reasoning, and every `publish_artifact` call in full,
 * which is how artifacts reach the page. Every other tool call keeps its name and state, but its
 * input and output become null: they can hold page text, connection reads and the starter's own
 * data. Approval, question and sign-in prompts and their answers are left out, since a reader
 * never answers them; a turn that waits on one keeps its `turn.paused`, with no prompt ids. Pure: an event of a type not listed here is left out too, so a newer eve's
 * events stay hidden until they are reviewed. Events follow eve 1.5's `SessionStreamEvent`.
 */
import { Option, Schema } from "effect";

/** The tool whose output is the artifact itself. */
const ARTIFACT_TOOL = "publish_artifact";

/** What a reader sees of a failed tool call's message. */
const HIDDEN_FAILURE = "The tool call failed.";

/** Facts and progress records that carry no tool input or output, passed through as they are. */
const KEPT = new Set([
  "session.started",
  "session.ended",
  "delivery.admitted",
  "delivery.consumed",
  "delivery.settled",
  "turn.started",
  "turn.settled",
  "model.requested",
  "model.started",
  "model.retried",
  "model.settled",
  "content.delta",
  "content.completed",
  "child.opened",
  "child.sent",
  "context.started",
  "context.settled",
  "usage.recorded",
  "task.started",
  "call.started",
]);

/** Where a reader read the event: its line, and whether it ends the line (`SessionEventMeta`). */
const Meta = Schema.Struct({
  position: Schema.Struct({ line: Schema.Number, index: Schema.Number }),
  at: Schema.String,
  endOfLine: Schema.optional(Schema.Boolean),
  next: Schema.optional(Schema.Number),
});

type Meta = typeof Meta.Type;

/** A `Meta` built field by field, so an absent end stays absent. */
type MetaDraft = { -readonly [Key in keyof Meta]: Meta[Key] };

const Envelope = Schema.Struct({
  type: Schema.String,
  scope: Schema.optional(Schema.Unknown),
  data: Schema.Unknown,
  meta: Schema.optional(Meta),
});

type Envelope = typeof Envelope.Type;

/** A failure (`ErrorInfo`), read only for its code. */
const Failure = Schema.Struct({ code: Schema.optional(Schema.String) });

const hidden = (failure: typeof Failure.Type | undefined) =>
  failure && { code: failure.code ?? "failed", message: HIDDEN_FAILURE };

const CallRequested = Schema.Struct({
  callId: Schema.String,
  owner: Schema.optional(Schema.Unknown),
  capability: Schema.Struct({
    kind: Schema.String,
    name: Schema.String,
    label: Schema.optional(Schema.String),
    remote: Schema.optional(Schema.Boolean),
    hidden: Schema.optional(Schema.Boolean),
  }),
  inputError: Schema.optional(Failure),
});

const CallInput = Schema.Struct({
  callId: Schema.String,
  name: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.String),
});

const CallProgress = Schema.Struct({ callId: Schema.String });

const CallSettled = Schema.Struct({
  callId: Schema.String,
  outcome: Schema.String,
  outputOf: Schema.optional(Schema.Unknown),
  reason: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Unknown),
  error: Schema.optional(Failure),
});

const TaskEnded = Schema.Struct({
  taskId: Schema.String,
  outcome: Schema.String,
  reason: Schema.optional(Schema.String),
  error: Schema.optional(Failure),
});

const TurnPaused = Schema.Struct({ turnId: Schema.String });

const decodeEnvelope = Schema.decodeUnknownOption(Envelope);
const decodeTurn = Schema.decodeUnknownOption(TurnPaused);
const decodeRequested = Schema.decodeUnknownOption(CallRequested);
const decodeInput = Schema.decodeUnknownOption(CallInput);
const decodeProgress = Schema.decodeUnknownOption(CallProgress);
const decodeSettled = Schema.decodeUnknownOption(CallSettled);
const decodeTaskEnded = Schema.decodeUnknownOption(TaskEnded);

/** The tool a call event names, for the facts and records that name one. */
function toolOf(event: Envelope) {
  if (event.type === "call.requested") {
    return Option.getOrUndefined(decodeRequested(event.data))?.capability.name;
  }

  return event.type === "call.input"
    ? Option.getOrUndefined(decodeInput(event.data))?.name
    : undefined;
}

/** The call an event belongs to, for the `call.*` facts and records. */
const callOf = (event: Envelope) => Option.getOrUndefined(decodeProgress(event.data))?.callId;

/** The ids of the calls to `publish_artifact`. */
function artifactCalls(events: readonly Envelope[]) {
  const ids = new Set<string>();

  for (const event of events) {
    const callId = callOf(event);

    if (callId !== undefined && toolOf(event) === ARTIFACT_TOOL) ids.add(callId);
  }

  return ids;
}

/** The event's data as a reader gets it, or None to leave the event out. */
function readerData(event: Envelope, artifacts: ReadonlySet<string>): Option.Option<unknown> {
  const { type, data } = event;

  if (KEPT.has(type)) return Option.some(data);

  const callId = callOf(event);

  if (type.startsWith("call.") && callId !== undefined && artifacts.has(callId)) {
    return Option.some(data);
  }

  switch (type) {
    case "call.requested":
      return Option.map(decodeRequested(data), (call) => ({
        callId: call.callId,
        owner: call.owner,
        capability: call.capability,
        input: null,
        inputError: hidden(call.inputError),
      }));
    case "call.input":
      return Option.map(decodeInput(data), (call) => ({
        callId: call.callId,
        name: call.name,
        kind: call.kind,
        delta: "",
      }));
    case "call.progress":
      return Option.map(decodeProgress(data), (call) => ({ callId: call.callId, output: null }));
    case "call.settled":
      return Option.map(decodeSettled(data), (call) => ({
        callId: call.callId,
        outcome: call.outcome,
        output: null,
        outputOf: call.outputOf,
        reason: call.reason,
        cause: call.cause,
        error: hidden(call.error),
      }));
    // The turn waits on the starter: a reader's page says so instead of "Working". The prompts it
    // waits on are left out, so their ids go too.
    case "turn.paused":
      return Option.map(decodeTurn(data), (turn) => ({ turnId: turn.turnId, awaiting: [] }));
    // A tool task's failure can quote the tool's input or output, as a call's can.
    case "task.ended":
      return Option.map(decodeTaskEnded(data), (task) => ({ ...task, error: hidden(task.error) }));
    default:
      return Option.none();
  }
}

/**
 * Moves the end of a line onto the line's last kept event when the event that ended it was left
 * out. eve's client holds a line back until it reads the event that ends it (`meta.endOfLine`).
 */
function endLine(kept: Envelope[], dropped: Envelope) {
  const end = dropped.meta;
  const last = kept.at(-1);

  if (!end || end.endOfLine === false || !last?.meta) return;

  if (last.meta.position.line !== end.position.line) return;

  const meta: MetaDraft = {
    position: last.meta.position,
    at: last.meta.at,
  };

  if (end.endOfLine !== undefined) meta.endOfLine = end.endOfLine;

  if (end.next !== undefined) meta.next = end.next;

  kept[kept.length - 1] = { ...last, meta };
}

/** A shared chat's events as a reader sees them; the starter's are never filtered. */
export function readerEvents(events: readonly unknown[]): Envelope[] {
  const envelopes = events.flatMap((event) => Option.toArray(decodeEnvelope(event)));
  const artifacts = artifactCalls(envelopes);
  const kept: Envelope[] = [];

  for (const event of envelopes) {
    const data = readerData(event, artifacts);

    if (Option.isSome(data)) {
      kept.push({ ...event, data: data.value });
    } else {
      endLine(kept, event);
    }
  }

  return kept;
}
