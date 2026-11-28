/**
 * Gmail access through Google sign-in (ADR 0041). Pure and client-safe: the API decides a
 * member's mail state from these rules, and the web app shows it.
 */

import { Schema } from "effect";
import type { MailboxStatus } from "./index.ts";

export const GOOGLE_CALENDAR_READ_SCOPE =
  "https://www.googleapis.com/auth/calendar.events.readonly";

/** Send as the member. Sensitive, no CASA. */
export const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";

/** Read mail, for the sync. Restricted (CASA). */
export const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

/** Google sign-in asks for these on top of `openid email profile`. */
export const GMAIL_SCOPES: readonly string[] = [GMAIL_SEND_SCOPE, GMAIL_READONLY_SCOPE];

/** Scopes that also allow a send, or a read. A grant can hold a wider scope than we ask for. */
const SEND_SCOPES = new Set([
  GMAIL_SEND_SCOPE,
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://mail.google.com/",
]);

const READ_SCOPES = new Set([
  GMAIL_READONLY_SCOPE,
  "https://www.googleapis.com/auth/gmail.modify",
  "https://mail.google.com/",
]);

/**
 * The scopes in a stored or returned `scope` value, in order and without duplicates. better-auth
 * stores them with commas; Google returns them with spaces.
 */
export function parseScopes(scope: string | null | undefined): string[] {
  if (!scope) return [];

  return [...new Set(scope.split(/[\s,]+/).filter(Boolean))];
}

/** What a grant allows. Granular consent can drop one Gmail scope or both. */
export const MAIL_ACCESS = ["send_and_read", "send", "read", "none"] as const;

export const MailAccess = Schema.Literals(MAIL_ACCESS);

export type MailAccess = (typeof MAIL_ACCESS)[number];

export function gmailAccess(scopes: Iterable<string>): MailAccess {
  let send = false;
  let read = false;

  for (const scope of scopes) {
    send ||= SEND_SCOPES.has(scope);
    read ||= READ_SCOPES.has(scope);
  }

  if (send && read) return "send_and_read";

  if (send) return "send";

  return read ? "read" : "none";
}

/**
 * The member's mail state, as the web app shows it:
 *
 * - `connected`: the CRM can send as them (and also read, when `gmail.readonly` was granted).
 * - `not_granted`: no mailbox, or the grant has no send scope. Ask for the scopes again.
 * - `needs_reconnect`: Google refused the refresh token. Sign in with Google again.
 * - `paused`: the sync is stopped on purpose.
 */
export const MAIL_STATES = [
  "connected",
  "not_granted",
  "needs_reconnect",
  "paused",
  "disconnected",
  "read_only",
] as const;

export const MailState = Schema.Literals(MAIL_STATES);

export type MailState = (typeof MAIL_STATES)[number];

export interface MailboxGrant {
  readonly status: MailboxStatus;
  readonly grantedScopes: readonly string[];
}

export function mailState(mailbox: MailboxGrant | null): MailState {
  if (!mailbox) return "not_granted";

  if (mailbox.status === "disconnected") return "disconnected";

  if (mailbox.status === "needs_reconnect") return "needs_reconnect";

  const access = gmailAccess(mailbox.grantedScopes);

  if (
    access === "read" ||
    (access === "none" && mailbox.grantedScopes.includes(GOOGLE_CALENDAR_READ_SCOPE))
  )
    return "read_only";

  if (access !== "send_and_read" && access !== "send") return "not_granted";

  return mailbox.status === "paused" ? "paused" : "connected";
}

/** Mail and calendar share Google consent. Mail sends use the latest mailbox, while
 * calendar reads may use any connected account that granted event access. */
export function googleConnectionState(mailboxes: readonly MailboxGrant[]) {
  const mailbox = mailboxes[0];
  const state = mailState(mailbox ?? null);

  const needsMailRead =
    mailbox?.status === "active" && gmailAccess(mailbox.grantedScopes) === "send";

  const needsCalendar = !mailboxes.some(
    (box) =>
      (box.status === "active" || box.status === "paused") &&
      box.grantedScopes.includes(GOOGLE_CALENDAR_READ_SCOPE),
  );

  const missingGoogleAccess =
    needsMailRead && needsCalendar
      ? "mail_and_calendar"
      : needsMailRead
        ? "mail"
        : needsCalendar
          ? "calendar"
          : null;

  return { mailState: state, missingGoogleAccess };
}

/** The action to offer: `connect` asks for the scopes, `reconnect` signs in again. */
export type MailNudge = "connect" | "reconnect";

export function mailNudge(state: MailState): MailNudge | null {
  if (state === "not_granted" || state === "disconnected" || state === "read_only")
    return "connect";

  return state === "needs_reconnect" ? "reconnect" : null;
}
