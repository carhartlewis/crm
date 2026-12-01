import { Option, Schema } from "effect";

/** A diagnostic line's details: flat values, written as JSON. */
export interface TraceDetails {
  readonly [key: string]: string | number | boolean | null | undefined;
}

/** Records one native browser event (ADR 0049): what happened, and what it was about. */
export type Trace = (event: string, details?: TraceDetails) => void;

export const noTrace: Trace = () => undefined;

/** A trace that writes one timestamped line per event, for the dev app's log. */
export const lineTrace =
  (write: (line: string) => void, now = () => new Date()): Trace =>
  (event, details = {}) =>
    write(`[native-browser] ${now().toISOString()} ${event} ${JSON.stringify(details)}`);

/** What the trace reads of a CDP message: its id and method, the input it carries, its error. */
const CdpMessage = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.optional(Schema.Number),
    method: Schema.optional(Schema.String),
    params: Schema.optional(
      Schema.Struct({
        type: Schema.optional(Schema.String),
        x: Schema.optional(Schema.Number),
        y: Schema.optional(Schema.Number),
      }),
    ),
    error: Schema.optional(Schema.Struct({ message: Schema.optional(Schema.String) })),
  }),
);

const CdpLine = (line: string) =>
  Option.getOrUndefined(Schema.decodeUnknownOption(CdpMessage)(line));

/** Methods traced even when they succeed: input and navigation. */
const TRACED = /^(?:Input\.|Page\.navigate$|Page\.reload$|Target\.(?:create|close)Target$)/;

/**
 * Traces one agent CDP connection: input and navigation with their outcome and time, every
 * failed command, and the debugger detaching under the driver.
 */
export function traceCdp(trace: Trace, now = () => performance.now()) {
  const pending = new Map<
    number,
    { method: string; type?: string; x?: number; y?: number; at: number }
  >();

  return {
    received(line: string) {
      const message = CdpLine(line);

      if (message?.id === undefined || !message.method) return;

      if (pending.size > 1000) pending.clear();

      pending.set(message.id, {
        method: message.method,
        type: message.params?.type,
        x: message.params?.x,
        y: message.params?.y,
        at: now(),
      });
    },
    sent(line: string) {
      const message = CdpLine(line);

      if (!message) return;

      if (message.method === "Target.detachedFromTarget" || message.method === "Inspector.detached")
        trace("cdp.event", { method: message.method });

      if (message.id === undefined) return;

      const request = pending.get(message.id);

      pending.delete(message.id);

      if (!request || (!message.error && !TRACED.test(request.method))) return;

      trace(message.error ? "cdp.failed" : "cdp.ok", {
        method: request.method,
        type: request.type,
        x: request.x,
        y: request.y,
        ms: Math.round(now() - request.at),
        error: message.error?.message,
      });
    },
  };
}
