import { Option, Schema } from "effect";
import type { Json } from "../chat/index.ts";
import { ID_PREFIXES, isRecordId } from "../ids/index.ts";

/**
 * What the agent learns about records (ADR 0024): proposed contact facts, contact briefs, the
 * email and meeting activity it logs, and the record a chat is about. The API stores what the
 * agent writes through `comp__` tools; the web shows it. Rules shared by both live here.
 */

/** The record kinds a chat can be about (a record sheet's Agent tab). */
export const CHAT_RECORD_KINDS = ["policy", "vendor", "risk", "control", "person"] as const;

export type ChatRecordKind = (typeof CHAT_RECORD_KINDS)[number];

const CHAT_RECORD_KIND_SET = new Set<string>(CHAT_RECORD_KINDS);

export function isChatRecordKind(value: string): value is ChatRecordKind {
  return CHAT_RECORD_KIND_SET.has(value);
}

/** Whether `id` is a valid id for a record of `kind`. */
export function isRecordOfKind(kind: keyof typeof ID_PREFIXES, id: string) {
  return isRecordId(ID_PREFIXES[kind], id);
}

export const isContactFactId = (value: string) => isRecordId(ID_PREFIXES.contact_fact, value);

/** The contact columns the agent may record a value for, and how the sheet labels them. */
export const CONTACT_FACT_FIELDS = [
  { column: "email", label: "Email" },
  { column: "phone", label: "Phone" },
  { column: "title", label: "Title" },
  { column: "image_url", label: "Photo" },
  { column: "seniority", label: "Seniority" },
  { column: "function", label: "Function" },
  { column: "linkedin_url", label: "LinkedIn" },
  { column: "twitter_url", label: "X" },
  { column: "github_url", label: "GitHub" },
] as const;

export type ContactFactField = (typeof CONTACT_FACT_FIELDS)[number]["column"];

const FACT_FIELD_SET = new Set<string>(CONTACT_FACT_FIELDS.map((field) => field.column));

export function isContactFactField(value: string): value is ContactFactField {
  return FACT_FIELD_SET.has(value);
}

/** How sure the agent is: `verified` from a primary source, then `probable`, then `possible`. */
export const FACT_BANDS = ["verified", "probable", "possible"] as const;

export type FactBand = (typeof FACT_BANDS)[number];

const FACT_BAND_SET = new Set<string>(FACT_BANDS);

export function isFactBand(value: string): value is FactBand {
  return FACT_BAND_SET.has(value);
}

/** The band a score falls in, when the agent gives none. */
export function bandFor(score: number): FactBand {
  if (score >= 0.85) return "verified";

  return score >= 0.6 ? "probable" : "possible";
}

export const FACT_BAND_LABELS: Record<FactBand, string> = {
  verified: "Verified",
  probable: "Probable",
  possible: "Possible",
};

/**
 * A fact's life: the agent records it, and it is applied at once (the contact column takes the
 * value) unless it would replace a member's own value; then it waits as `proposed` until a member
 * applies or dismisses it. A newer proposal for the same field supersedes it.
 */
export const FACT_STATUSES = ["proposed", "applied", "dismissed", "superseded"] as const;

export type FactStatus = (typeof FACT_STATUSES)[number];

/**
 * A mailbox check's verdict on an email (ADR 0027). Found addresses are guesses until checked:
 * `valid` accepts mail, `catch_all` is a domain that accepts any address, `risky` and `unknown`
 * could not be confirmed, `invalid` bounces.
 */
export const EMAIL_STATUSES = ["valid", "catch_all", "risky", "invalid", "unknown"] as const;

export type EmailStatus = (typeof EMAIL_STATUSES)[number];

const EMAIL_STATUS_SET = new Set<string>(EMAIL_STATUSES);

export function isEmailStatus(value: string): value is EmailStatus {
  return EMAIL_STATUS_SET.has(value);
}

export const EMAIL_STATUS_LABELS: Record<EmailStatus, string> = {
  valid: "Verified",
  catch_all: "Catch-all",
  risky: "Unverified",
  invalid: "Bounces",
  unknown: "Unverified",
};

/**
 * How sure an email fact is, from its check, whatever score the agent gave: a verified address
 * fills the contact, a catch-all domain's address fills an empty field (most company domains
 * accept any address), and an unconfirmed one is not saved. `null`: the address bounces.
 */
export function emailFactScore(status: EmailStatus): number | null {
  if (status === "invalid") return null;

  if (status === "valid") return 0.95;

  return status === "catch_all" ? 0.7 : 0.5;
}

/** A line check's verdict on a phone number: `live`, `dead`, or `unchecked` (no country code). */
export const PHONE_STATUSES = ["live", "dead", "unchecked"] as const;

export type PhoneStatus = (typeof PHONE_STATUSES)[number];

/**
 * How sure a phone fact is, from its line check: a live line fills the contact, an unchecked
 * number fills only an empty field, and a dead line is not saved (`null`).
 */
export function phoneFactScore(status: PhoneStatus): number | null {
  if (status === "dead") return null;

  return status === "live" ? 0.8 : 0.6;
}

/** The phone line types research reports. */
export const PHONE_TYPES = ["mobile", "work", "other"] as const;

export type PhoneType = (typeof PHONE_TYPES)[number];

/** How sure the agent must be before a fact changes a contact without asking. */
export const AUTO_APPLY_SCORE = 0.6;

/** How sure it must be before a fact may replace a member's own value (with Jev's agreement). */
export const REPLACE_SCORE = 0.9;

/**
 * Jev's reading of a new value against a member's own: `same` thing in other words (VP Eng and
 * VP of Engineering), a real `update` (a new job), or `unsure`.
 */
export type FactJudgement = "same" | "update" | "unsure";

/**
 * What happens to a fact the agent records: `applied` to the contact, `proposed` for a member to
 * decide (rare), `kept` (the member's value stays and the fact is not stored), or `too_unsure`
 * (not stored).
 */
export type FactOutcome = "applied" | "proposed" | "kept" | "too_unsure";

/** One way of writing a value for comparison: case, spaces, scheme, `www.` and a final `/`. */
function comparable(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?/, "")
    .replace(/\/+$/, "")
    .replace(/\s+/g, " ");
}

export function sameFactValue(left: string, right: string) {
  return comparable(left) === comparable(right);
}

export interface FactSituation {
  readonly score: number;
  readonly value: string;
  /** The contact's value for the field now. */
  readonly current: string | null;
  /** The current value came from the agent (an applied fact), so newer research may replace it. */
  readonly agentOwned: boolean;
  /** Jev's reading, asked only when the fact would replace a member's value. */
  readonly judgement?: FactJudgement | null | undefined;
}

/** Whether a fact replaces a member's value, so Jev should judge it before `factOutcome`. */
export function needsJudgement(situation: Omit<FactSituation, "judgement">) {
  return (
    situation.score >= AUTO_APPLY_SCORE &&
    Boolean(situation.current?.trim()) &&
    !situation.agentOwned &&
    !sameFactValue(situation.current ?? "", situation.value)
  );
}

/**
 * The agent fills contacts without asking (ADR 0025): a sure fact fills an empty field, confirms
 * the same value, or replaces what the agent wrote before. A member's own value stays unless Jev
 * reads the fact as a real update and the agent is very sure; only a very sure fact that Jev can't
 * place waits for a member.
 */
export function factOutcome(situation: FactSituation): FactOutcome {
  if (situation.score < AUTO_APPLY_SCORE) return "too_unsure";

  if (!needsJudgement(situation)) return "applied";

  if (situation.judgement === "same") return "kept";

  if (situation.score < REPLACE_SCORE) return "kept";

  return situation.judgement === "update" ? "applied" : "proposed";
}

/** The decisions a member makes on a proposed fact. */
export const FACT_DECISIONS = ["applied", "dismissed"] as const;

export type FactDecision = (typeof FACT_DECISIONS)[number];

const FACT_DECISION_SET = new Set<string>(FACT_DECISIONS);

export function isFactDecision(value: string): value is FactDecision {
  return FACT_DECISION_SET.has(value);
}

/** A job the contact held before the current one. */
export const PreviousRole = Schema.Struct({
  title: Schema.String,
  company: Schema.String,
  years: Schema.optional(Schema.NullOr(Schema.String)),
});

export type PreviousRole = typeof PreviousRole.Type;

/** The structured part of a contact brief (`contact_brief.sections`). */
export const BriefSections = Schema.Struct({
  currentRole: Schema.optional(Schema.NullOr(Schema.String)),
  tenure: Schema.optional(Schema.NullOr(Schema.String)),
  previousRoles: Schema.optional(Schema.Array(PreviousRole)),
  seniority: Schema.optional(Schema.NullOr(Schema.String)),
  function: Schema.optional(Schema.NullOr(Schema.String)),
  location: Schema.optional(Schema.NullOr(Schema.String)),
});

export type BriefSections = typeof BriefSections.Type;

const decodeSections = Schema.decodeUnknownOption(BriefSections);

/** A synced `sections` value, or empty sections when it doesn't match. */
export function readBriefSections(value: Json): BriefSections {
  return Option.getOrElse(decodeSections(value), () => ({}));
}

/** `meta` of an email activity the agent logged from a thread. */
export const EmailMeta = Schema.Struct({
  messages: Schema.optional(Schema.Number),
  lastReplyAt: Schema.optional(Schema.NullOr(Schema.String)),
});

/** `meta` of a meeting activity the agent logged from a calendar event. */
export const MeetingMeta = Schema.Struct({
  durationMinutes: Schema.optional(Schema.Number),
  attendees: Schema.optional(Schema.Number),
});

const decodeEmailMeta = Schema.decodeUnknownOption(EmailMeta);
const decodeMeetingMeta = Schema.decodeUnknownOption(MeetingMeta);

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** The parts of an activity's `meta` that email and meeting logs set (others are ignored). */
export interface ActivityMeta {
  readonly messages?: number;
  readonly lastReplyAt?: string | null;
  readonly durationMinutes?: number;
  readonly attendees?: number;
}

/** "12 messages" for an email thread, "45 min · 4 attendees" for a meeting; null otherwise. */
export function activityMetaLine(type: string, meta: ActivityMeta | null): string | null {
  if (type === "email") {
    const email = Option.getOrNull(decodeEmailMeta(meta));

    return email?.messages ? plural(email.messages, "message") : null;
  }

  if (type === "meeting") {
    const meeting = Option.getOrNull(decodeMeetingMeta(meta));

    const parts = [
      meeting?.durationMinutes ? `${meeting.durationMinutes} min` : null,
      meeting?.attendees ? plural(meeting.attendees, "attendee") : null,
    ].filter((part) => part !== null);

    return parts.length > 0 ? parts.join(" · ") : null;
  }

  return null;
}

/** The fields of an activity row the relationship summary reads. */
export interface RelationshipActivity {
  readonly type: string;
  readonly contact_id: string | null;
  readonly subject: string | null;
  readonly occurred_at: string;
  readonly meta: ActivityMeta | null;
}

export interface Relationship {
  /** Email messages logged with them (a thread counts its messages, else one). */
  readonly emails: number;
  /** The latest reply in a logged thread, or the latest email when none says. */
  readonly lastEmailAt: string | null;
  /** Meetings held so far. */
  readonly meetings: number;
  readonly nextMeeting: { readonly at: string; readonly subject: string | null } | null;
}

/** "We know them": emails and meetings logged with one contact, as of `now` (ISO). */
export function relationship(
  activities: readonly RelationshipActivity[],
  contactId: string,
  now = new Date().toISOString(),
): Relationship {
  let emails = 0;
  let lastEmailAt: string | null = null;
  let meetings = 0;
  let nextMeeting: Relationship["nextMeeting"] = null;

  for (const activity of activities) {
    if (activity.contact_id !== contactId) continue;

    if (activity.type === "email") {
      const meta = Option.getOrNull(decodeEmailMeta(activity.meta));
      const last = meta?.lastReplyAt ?? activity.occurred_at;

      emails += meta?.messages ?? 1;

      if (lastEmailAt === null || last > lastEmailAt) lastEmailAt = last;
    }

    if (activity.type === "meeting") {
      if (activity.occurred_at <= now) meetings += 1;
      else if (nextMeeting === null || activity.occurred_at < nextMeeting.at) {
        nextMeeting = { at: activity.occurred_at, subject: activity.subject };
      }
    }
  }

  return { emails, lastEmailAt, meetings, nextMeeting };
}
