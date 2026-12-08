/**
 * The tools a chat ran, read from its eve session's events (ADR 0064), for the one-time kind
 * backfill. A tool counts when its call completed, as the agent's `chat-kind` hook counts them.
 * Pure: events that are not call events, or don't decode, are skipped.
 */
import { Option, Schema } from "effect";

const CallRequested = Schema.Struct({
  type: Schema.Literal("call.requested"),
  data: Schema.Struct({
    callId: Schema.String,
    capability: Schema.Struct({ kind: Schema.String, name: Schema.String }),
  }),
});

const CallSettled = Schema.Struct({
  type: Schema.Literal("call.settled"),
  data: Schema.Struct({ callId: Schema.String, outcome: Schema.String }),
});

const decodeCallEvent = Schema.decodeUnknownOption(Schema.Union([CallRequested, CallSettled]));

/** The names of the tools whose calls completed, once each, in the order they were asked for. */
export function toolNamesInEvents(events: readonly unknown[]): string[] {
  const requested = new Map<string, string>();
  const completed = new Set<string>();

  for (const raw of events) {
    const event = decodeCallEvent(raw);

    if (Option.isNone(event)) continue;

    const { type, data } = event.value;

    if (type === "call.requested") {
      if (data.capability.kind === "tool") requested.set(data.callId, data.capability.name);
    } else if (data.outcome === "completed") {
      completed.add(data.callId);
    }
  }

  const names = new Set<string>();

  for (const [callId, name] of requested) {
    if (completed.has(callId)) names.add(name);
  }

  return [...names];
}
