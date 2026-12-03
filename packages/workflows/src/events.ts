import { Schema } from "effect";
import { EventTypeSchema, type EventType } from "@comp/core/events";

/**
 * The workflow side of the event catalog. The catalog itself lives in `@comp/core/events` (ADR
 * 0054): an event holds ids and fixed codes only, and steps read the details by id through
 * `comp.tools`. The API writes each event to the `workflow_event` outbox in the transaction that
 * caused it.
 */
export {
  CUSTOMER_EVENTS,
  EVENT_LABELS,
  EVENT_SUBJECTS,
  EVENT_TYPES,
  EventTypeSchema,
  emittersOf,
  type EventPayload,
  type EventType,
  isEventType,
  STEP_EVENTS,
  type SubjectKind,
} from "@comp/core/events";

/**
 * The events step code may emit with `comp.emit(type, subjectId)`: the catalog's events with
 * `emitters`. The other events come from the API's own writes, so a step cannot fake them.
 */
export const EMITTABLE_EVENTS = [
  "company.researched",
  "contact.researched",
  "deal.researched",
  "field.filled",
] as const satisfies readonly EventType[];

export type EmittableEvent = (typeof EMITTABLE_EVENTS)[number];

export function isEmittableEvent(value: string): value is EmittableEvent {
  return EMITTABLE_EVENTS.some((type) => type === value);
}

/** `inputs.event` of every step in a run that an event started. */
export const WorkflowEventPayload = Schema.Struct({
  type: EventTypeSchema,
  subjectId: Schema.String,
  actorUserId: Schema.NullOr(Schema.String),
  occurredAt: Schema.String,
});

export type WorkflowEventPayload = typeof WorkflowEventPayload.Type;

/** A stored trigger row, as far as matching needs it. */
export interface TriggerRow {
  readonly id: string;
  readonly type: "event" | "schedule";
  readonly enabled: boolean;
  readonly config: { readonly event?: string };
}

/**
 * The IDs of the triggers that this event starts: enabled event triggers of the same type, in the
 * order given. The dispatcher still checks that each trigger's workflow is active and not paused.
 */
export function matchTriggers(
  event: Pick<WorkflowEventPayload, "type">,
  triggers: readonly TriggerRow[],
): string[] {
  return triggers.flatMap((trigger) =>
    trigger.type === "event" && trigger.enabled && trigger.config.event === event.type
      ? [trigger.id]
      : [],
  );
}
