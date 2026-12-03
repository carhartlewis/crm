import { Schema } from "effect";
import { LINK_SOURCE_KINDS } from "../compliance/index.ts";
import { ID_PREFIXES, isRecordId } from "../ids/index.ts";

/**
 * How the catalog declares an event (ADR 0054, spec 8.2). A payload holds ids and fixed codes
 * only: listeners and steps read current rows by id, so no payload carries a name, an email or
 * any other text that could go stale or leak.
 */

/**
 * The record an event is about: a table with a record id, a better-auth user or workspace,
 * `field` (a field definition, the name the CRM's workflow runs store), or `link_source`: a
 * source whose control links Jev picks (`LINK_SOURCE_KINDS`), such as a vendor finding.
 */
export type SubjectKind = keyof typeof ID_PREFIXES | "user" | "workspace" | "field" | "link_source";

/** `customer` shows in the workflow trigger picker, `internal` only feeds the hub, `retired` keeps
 *  stored workflow versions decoding but is hidden from the picker. */
export type EventAudience = "customer" | "internal" | "retired";

/** The fields a payload may hold, made with `eventField`. */
export type PayloadFields = Readonly<Record<string, Schema.Constraint>>;

const BETTER_AUTH_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Fields made with `eventField`, so `defineEvent` can tell an id or a code from free text. */
const allowed = new WeakSet<Schema.Constraint>();

const mark = <S extends Schema.Constraint>(schema: S): S => {
  allowed.add(schema);

  return schema;
};

const isBetterAuth = (kind: SubjectKind): kind is "user" | "workspace" =>
  kind === "user" || kind === "workspace";

/** The id check for a subject kind: its record id (or an older UUID), or a better-auth id. */
export function subjectIdSchema(kind: SubjectKind) {
  if (isBetterAuth(kind)) return Schema.String.check(Schema.isPattern(BETTER_AUTH_ID));

  if (kind === "link_source") {
    // Each link source kind is the table of its source.
    const prefixes = LINK_SOURCE_KINDS.map((table) => ID_PREFIXES[table]);

    return Schema.String.check(
      Schema.makeFilter(
        (value: string) =>
          prefixes.some((prefix) => isRecordId(prefix, value)) || "not a link source id",
      ),
    );
  }

  const prefix = ID_PREFIXES[kind === "field" ? "field_definition" : kind];

  return Schema.String.check(
    Schema.makeFilter((value: string) => isRecordId(prefix, value) || `not a ${kind} id`),
  );
}

/** Builders for payload fields. Nothing else may appear in a payload. */
export const eventField = {
  /** A record id of `kind`. */
  id: (kind: SubjectKind) => mark(subjectIdSchema(kind)),
  /** One code of a closed list. */
  code: <const L extends readonly [string, ...string[]]>(values: L) =>
    mark(Schema.Literals(values)),
  /**
   * A code of an open but fixed form, such as a framework key (`soc2`), a task producer
   * (`hub:tasks`) or a UTC day (`2026-12-03`): short, with no spaces.
   */
  token: (pattern: RegExp) =>
    mark(Schema.String.check(Schema.isPattern(pattern), Schema.isMaxLength(64))),
  /** An optional id or code. */
  optional: <S extends Schema.Constraint>(field: S) => {
    if (!allowed.has(field)) throw new Error("eventField.optional takes an eventField");

    return mark(Schema.optional(field));
  },
  /** An id or code that may be null. */
  nullable: <S extends Schema.Constraint>(field: S) => {
    if (!allowed.has(field)) throw new Error("eventField.nullable takes an eventField");

    return mark(Schema.NullOr(field));
  },
};

/** Whether a field was made with `eventField`. */
export function isEventField(field: Schema.Constraint) {
  return allowed.has(field);
}

export interface EventDefinition<
  P extends PayloadFields = PayloadFields,
  A extends EventAudience = EventAudience,
> {
  readonly subject: SubjectKind;
  readonly audience: A;
  /** The trigger line: "When a control changes state". */
  readonly label: string;
  readonly payload: P;
  /** The decoder of the stored payload. */
  readonly schema: Schema.Struct<P>;
  /** The system workflows (preset keys) whose steps may record it with `comp.emit`. */
  readonly emitters: readonly string[];
}

/**
 * Declares one event. A payload field that is not an `eventField` fails at import, so a catalog
 * with free text cannot load.
 */
export function defineEvent<const P extends PayloadFields, const A extends EventAudience>(def: {
  readonly subject: SubjectKind;
  readonly audience: A;
  readonly label: string;
  readonly payload: P;
  readonly emitters?: readonly string[];
}): EventDefinition<P, A> {
  if (!def.label.startsWith("When ")) throw new Error(`"${def.label}" must start with "When "`);

  for (const [key, field] of Object.entries(def.payload)) {
    if (!allowed.has(field)) {
      throw new Error(`payload.${key} must be an eventField id or code, never free text`);
    }
  }

  return {
    subject: def.subject,
    audience: def.audience,
    label: def.label,
    payload: def.payload,
    schema: Schema.Struct(def.payload),
    emitters: def.emitters ?? [],
  };
}
