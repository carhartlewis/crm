import { Schema } from "effect";

/**
 * The v1 event catalog (spec 4.5). An event holds IDs only: steps read the details by ID through
 * `comp.tools`. The API writes each event to the `workflow_event` outbox in the transaction that
 * caused it.
 */
export const EVENT_TYPES = [
  "company.created",
  "contact.created",
  "deal.created",
  "deal.stage_changed",
  "company.researched",
  "contact.researched",
  "deal.researched",
  "mailbox.sync_due",
  "member.joined",
  "field.filled",
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

export const EventTypeSchema = Schema.Literals(EVENT_TYPES);

/** What an event is about. */
export type SubjectKind = "company" | "contact" | "deal" | "user" | "field";

export const EVENT_SUBJECTS: Readonly<Record<EventType, SubjectKind>> = {
  "company.created": "company",
  "contact.created": "contact",
  "deal.created": "deal",
  "deal.stage_changed": "deal",
  "company.researched": "company",
  "contact.researched": "contact",
  "deal.researched": "deal",
  "mailbox.sync_due": "user",
  "member.joined": "user",
  "field.filled": "field",
};

/** The trigger line on the canvas and in the list: "When a company is created". */
export const EVENT_LABELS: Readonly<Record<EventType, string>> = {
  "company.created": "When a company is created",
  "contact.created": "When a contact is created",
  "deal.created": "When a deal is created",
  "deal.stage_changed": "When a deal changes stage",
  "company.researched": "When a company is researched",
  "contact.researched": "When a contact is researched",
  "deal.researched": "When a deal is researched",
  "mailbox.sync_due": "When a mailbox is due to sync",
  "member.joined": "When someone joins the workspace",
  "field.filled": "When a field is filled",
};

/**
 * The events step code may emit with `comp.emit(type, subjectId)`. The other events come from the
 * API's own writes, so a step cannot fake them.
 */
export const EMITTABLE_EVENTS = [
  "company.researched",
  "contact.researched",
  "deal.researched",
  "field.filled",
] as const satisfies readonly EventType[];

export type EmittableEvent = (typeof EMITTABLE_EVENTS)[number];

export function isEventType(value: string): value is EventType {
  return EVENT_TYPES.some((type) => type === value);
}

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
