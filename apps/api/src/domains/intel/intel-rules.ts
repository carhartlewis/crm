/**
 * The checks and shapes of what the agent writes about records (ADR 0024), with no Effect
 * services: every rule here answers from its arguments.
 */
import { isCompanyId } from "@comp/core/company";
import {
  type BriefSections,
  type ContactFactField,
  isContactFactField,
  isContactId,
  isDealId,
  isFactBand,
  optionalEmail,
  optionalPhone,
  optionalProse,
  optionalText,
  optionalUrl,
  PHONE_TYPES,
  type PhoneType,
} from "@comp/core/records";
import { isPersonPhotoSource } from "@comp/core/storage";
import type { JsonValue } from "../records/records-store.ts";

export interface FactInput {
  readonly contactId: string;
  readonly field: string;
  readonly value: string;
  readonly score: number;
  /** For a phone fact: `mobile`, `work` or `other`, when research knows. */
  readonly phoneType?: string | null | undefined;
  readonly band?: string | null | undefined;
  readonly evidence?: readonly string[] | null | undefined;
  readonly sourceUrl?: string | null | undefined;
}

export interface BriefInput {
  readonly contactId: string;
  readonly narrative: string;
  readonly sections: BriefSections;
  readonly sourceUrl?: string | null | undefined;
}

export interface EmailInput {
  readonly threadId: string;
  readonly subject: string;
  readonly summary?: string | null | undefined;
  readonly occurredAt: string;
  readonly messages?: number | null | undefined;
  readonly lastReplyAt?: string | null | undefined;
  readonly contactId?: string | null | undefined;
  readonly companyId?: string | null | undefined;
  readonly dealId?: string | null | undefined;
  readonly externalUrl?: string | null | undefined;
}

export interface MeetingInput {
  readonly eventId: string;
  readonly subject: string;
  readonly summary?: string | null | undefined;
  readonly occurredAt: string;
  readonly durationMinutes?: number | null | undefined;
  readonly attendees?: number | null | undefined;
  readonly contactId?: string | null | undefined;
  readonly companyId?: string | null | undefined;
  readonly dealId?: string | null | undefined;
  readonly externalUrl?: string | null | undefined;
}

/** The records an activity points at. */
export interface ActivityRefs {
  readonly companyId: string | null;
  readonly contactId: string | null;
  readonly dealId: string | null;
}

type Refused = { readonly ok: false; readonly message: string };

const refused = (message: string): Refused => ({ ok: false, message });

/** A timestamp from the agent; null when it doesn't parse. */
export function instant(value: string | null | undefined) {
  if (!value) return null;

  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? null : date;
}

export const text = (value: string | null | undefined, max: number) =>
  optionalText(value ?? null, max);

/** The shared checks of an email or meeting, and its normalised values. */
export function activityInput(input: EmailInput | MeetingInput):
  | Refused
  | {
      readonly ok: true;
      readonly subject: string;
      readonly body: string | null;
      readonly occurredAt: Date;
      readonly externalUrl: string | null;
      readonly refs: ActivityRefs;
    } {
  const subject = text(input.subject, 300);
  const body = optionalProse(input.summary ?? null);
  const occurredAt = instant(input.occurredAt);
  const url = optionalUrl(input.externalUrl ?? null);

  if (!subject.ok) return refused(subject.message);

  if (!subject.value) return refused("Give it a subject");

  if (!body.ok) return refused(body.message);

  if (!occurredAt) return refused("That time is not valid");

  if (!url.ok) return refused(url.message);

  const refs = {
    companyId: input.companyId || null,
    contactId: input.contactId || null,
    dealId: input.dealId || null,
  };

  if (refs.companyId && !isCompanyId(refs.companyId)) {
    return refused("That company id is not valid");
  }

  if (refs.contactId && !isContactId(refs.contactId)) {
    return refused("That contact id is not valid");
  }

  if (refs.dealId && !isDealId(refs.dealId)) return refused("That deal id is not valid");

  return {
    ok: true,
    subject: subject.value,
    body: body.value,
    occurredAt,
    externalUrl: url.value,
    refs,
  };
}

/** An email's meta: how many messages it has and when the last reply came. */
export function emailMeta(input: EmailInput) {
  const lastReplyAt = instant(input.lastReplyAt);
  const messages = input.messages && input.messages > 0 ? Math.round(input.messages) : null;
  const meta: Record<string, JsonValue> = {};

  if (messages) meta["messages"] = messages;

  if (lastReplyAt) meta["lastReplyAt"] = lastReplyAt.toISOString();

  return meta;
}

/** A meeting's meta: its length and how many attended. */
export function meetingMeta(input: MeetingInput) {
  const meta: Record<string, JsonValue> = {};

  if (input.durationMinutes && input.durationMinutes > 0) {
    meta["durationMinutes"] = Math.round(input.durationMinutes);
  }

  if (input.attendees && input.attendees > 0) meta["attendees"] = Math.round(input.attendees);

  return meta;
}

/** Trims a brief's short line to 200 characters, or null when blank. */
const short = (value: string | null | undefined) =>
  value?.trim() ? value.trim().slice(0, 200) : null;

/** A brief's sections as stored: short lines and at most 20 previous roles. */
export function briefSections(sections: BriefSections): JsonValue {
  return {
    currentRole: short(sections.currentRole),
    tenure: short(sections.tenure),
    previousRoles: (sections.previousRoles ?? []).slice(0, 20).map((role) => ({
      title: role.title.slice(0, 200),
      company: role.company.slice(0, 200),
      years: short(role.years),
    })),
    seniority: short(sections.seniority),
    function: short(sections.function),
    location: short(sections.location),
  };
}

/** A fact the agent found, checked and normalised; `contactId` is a valid contact id. */
export interface CheckedFact {
  readonly ok: true;
  readonly field: ContactFactField;
  readonly value: string;
  readonly phoneType: PhoneType | null;
  readonly evidence: readonly string[];
  readonly sourceUrl: string | null;
}

/** The shape checks of a fact: its field, value, score, band and source. */
export function checkFact(input: FactInput): Refused | CheckedFact {
  if (!isContactFactField(input.field)) return refused("That field can't take a fact");

  const field: ContactFactField = input.field;
  const value = text(input.value, field.endsWith("_url") ? 500 : 200);

  if (!value.ok) return refused(value.message);

  const typed = value.value;

  if (!typed) return refused("Give the value");

  // Addresses and numbers are stored the way members' own are (lower-case email).
  const normalized =
    field === "email"
      ? optionalEmail(typed)
      : field === "phone"
        ? optionalPhone(typed)
        : { ok: true as const, value: typed };

  if (!normalized.ok || !normalized.value) {
    return refused(field === "email" ? "Give a full email address" : "Give a full phone number");
  }

  const factValue = normalized.value;

  if (field.endsWith("_url") && !optionalUrl(factValue).ok) return refused("Give a full URL");

  if (field === "image_url" && !isPersonPhotoSource(factValue)) {
    return refused(
      "A photo must be the photoUrl comp__find_photo or comp__linkedin_profile returned",
    );
  }

  if (!Number.isFinite(input.score) || input.score < 0 || input.score > 1) {
    return refused("Score is between 0 and 1");
  }

  if (input.band && !isFactBand(input.band)) {
    return refused("Band is verified, probable or possible");
  }

  const source = optionalUrl(input.sourceUrl ?? null);

  if (!source.ok) return refused(source.message);

  return {
    ok: true,
    field,
    value: factValue,
    phoneType: PHONE_TYPES.find((type): type is PhoneType => type === input.phoneType) ?? null,
    evidence: (input.evidence ?? []).slice(0, 10).map((line) => line.slice(0, 500)),
    sourceUrl: source.value,
  };
}
