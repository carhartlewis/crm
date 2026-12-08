import { Result, Schema } from "effect";
import { EVENTS } from "./catalog.ts";
import { type EventAudience, type SubjectKind, subjectIdSchema } from "./define.ts";

export {
  CONTROL_CHANGES,
  EVENTS,
  FRAMEWORK_CHANGES,
  POLICY_CHANGES,
  VENDOR_CHANGES,
} from "./catalog.ts";

export {
  defineEvent,
  type EventAudience,
  type EventDefinition,
  eventField,
  isEventField,
  type PayloadFields,
  type SubjectKind,
  subjectIdSchema,
} from "./define.ts";

export { CLOCK_EVENTS, DEDUPE_KEYS, type DedupeKeyName, utcDay } from "./dedupe.ts";

/**
 * The event catalog's derived lists and the event shapes the hub passes around (ADR 0054, spec
 * 8.2). Client-safe.
 */

export type EventType = keyof typeof EVENTS;

/** The decoded payload of an event type. */
export type EventPayload<T extends EventType> = (typeof EVENTS)[T]["schema"]["Type"];

/** What the stored payload of an event type looks like before decoding. */
export type EventPayloadInput<T extends EventType> = (typeof EVENTS)[T]["schema"]["Encoded"];

// SAFETY: `Object.keys` of the catalog record returns exactly its keys.
export const EVENT_TYPES = Object.keys(EVENTS) as readonly EventType[];

export const EventTypeSchema = Schema.Literals(EVENT_TYPES);

export function isEventType(value: string): value is EventType {
  return Object.hasOwn(EVENTS, value);
}

const pick = <V>(read: (type: EventType) => V) =>
  // SAFETY: built from every catalog type, so each key is present.
  Object.fromEntries(EVENT_TYPES.map((type) => [type, read(type)])) as Readonly<
    Record<EventType, V>
  >;

/** What each event is about. */
export const EVENT_SUBJECTS = pick<SubjectKind>((type) => EVENTS[type].subject);

/** The trigger line on the canvas and in the list: "When a control changes state". */
export const EVENT_LABELS = pick<string>((type) => EVENTS[type].label);

export const EVENT_AUDIENCES = pick<EventAudience>((type) => EVENTS[type].audience);

/** The events the workflow trigger picker offers. */
export const CUSTOMER_EVENTS = EVENT_TYPES.filter((type) => EVENTS[type].audience === "customer");

/** The events a step may name: customer events plus retired ones that stored versions use. */
export const STEP_EVENTS = EVENT_TYPES.filter((type) => EVENTS[type].audience !== "internal");

/** The system workflows (preset keys) whose steps may record an event with `comp.emit`. */
export function emittersOf(type: EventType): readonly string[] {
  return EVENTS[type].emitters;
}

/** A listener's event is its cause's depth plus 1; past this depth it is dropped (spec 8.2). */
export const MAX_EVENT_DEPTH = 10;

/** One stored event, as the hub decodes it (spec 8.3). */
export type HubEvent<T extends EventType = EventType> = {
  [K in T]: {
    readonly id: string;
    readonly type: K;
    readonly workspaceId: string;
    readonly subjectId: string;
    readonly actorUserId: string | null;
    readonly occurredAt: Date;
    readonly payload: EventPayload<K>;
    readonly depth: number;
  };
}[T];

/** An event to record: in an API write's transaction, or from a listener with `ctx.emit`. */
export type HubEventInput<T extends EventType = EventType> = {
  [K in T]: {
    readonly type: K;
    readonly subjectId: string;
    readonly payload: EventPayload<K>;
    /** A producer's retry key (spec 8.6), from `DEDUPE_KEYS`. */
    readonly dedupeKey?: string | null;
    readonly actorUserId?: string | null;
  };
}[T];

const subjectChecks = new Map<SubjectKind, ReturnType<typeof subjectIdSchema>>();

const subjectCheck = (kind: SubjectKind) => {
  const known = subjectChecks.get(kind);

  if (known) return known;

  const check = subjectIdSchema(kind);

  subjectChecks.set(kind, check);

  return check;
};

/** A `workflow_event` row as the hub reads it. */
export interface StoredEvent {
  readonly id: string;
  readonly type: string;
  readonly workspaceId: string;
  readonly subjectId: string | null;
  readonly actorUserId: string | null;
  readonly occurredAt: Date;
  readonly payload: unknown;
  readonly depth: number;
}

/**
 * Decodes a stored row with its type's payload schema, and checks the subject id against the
 * type's subject kind. Fails with a message for an unknown type or a payload that does not decode
 * (the hub fails such a delivery with `invalid`).
 */
export function decodeEvent(row: StoredEvent): Result.Result<HubEvent, string> {
  if (!isEventType(row.type)) return Result.fail(`unknown event type ${row.type}`);

  if (row.subjectId === null) return Result.fail(`${row.type} ${row.id} has no subject`);

  const definition = EVENTS[row.type];

  if (
    Result.isFailure(Schema.decodeUnknownResult(subjectCheck(definition.subject))(row.subjectId))
  ) {
    return Result.fail(`${row.type} ${row.id} subject is not a ${definition.subject} id`);
  }

  const payload = Schema.decodeUnknownResult(definition.schema)(row.payload);

  if (Result.isFailure(payload)) {
    return Result.fail(`${row.type} ${row.id} payload: ${payload.failure.message}`);
  }

  // SAFETY: the payload decoded with the schema of `row.type`, so the pair matches.
  return Result.succeed({ ...row, subjectId: row.subjectId, payload: payload.success } as HubEvent);
}

/** Encodes a payload for the `payload` column, checking it against its type's schema. */
export function encodePayload<T extends EventType>(type: T, payload: EventPayload<T>) {
  return Schema.encodeUnknownSync(EVENTS[type].schema)(payload);
}
