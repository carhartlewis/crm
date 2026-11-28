/**
 * Mail rules shared by the API (sync worker, `Mail.send`) and the web app (composer, never-log
 * settings). Pure and client-safe: no I/O, no clock, no env.
 *
 * - Addresses and Message-IDs are normalised once, so every comparison is exact.
 * - The conversation key of a message is the root Message-ID of its thread.
 * - The never-log list, owner attribution, record associations and send limits follow HubSpot
 *   (see `.scratch/gmail/research.md`, sections 3 and 5).
 */

import { Schema, SchemaTransformation } from "effect";
import { isOpenStage } from "../records/index.ts";

// ---------------------------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------------------------

/** A plain address: one `@`, no spaces or angle brackets, and a dotted host name. */
const ADDRESS = /^[^\s@<>()",;:]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+$/u;

/** RFC 5321 limit for a whole address. */
export const EMAIL_ADDRESS_MAX = 254;

/**
 * The canonical form of an address: trimmed, without angle brackets and in lower case. Returns
 * `null` when the input is not a plain address. Matching is by exact canonical address (HubSpot
 * matches contacts by the exact address in their Email property).
 */
export function normaliseAddress(input: string): string | null {
  let value = input.trim();

  if (value.startsWith("<") && value.endsWith(">")) value = value.slice(1, -1).trim();

  if (value.toLowerCase().startsWith("mailto:")) value = value.slice(7);

  value = value.toLowerCase();

  if (value.length > EMAIL_ADDRESS_MAX || !ADDRESS.test(value)) return null;

  return value;
}

/** The domain of a canonical address (`a@acme.com` → `acme.com`). */
export function addressDomain(address: string) {
  return address.slice(address.lastIndexOf("@") + 1);
}

/** A canonical address (the decoded type of {@link EmailAddressFromString}). */
export const EmailAddress = Schema.String.check(
  Schema.makeFilter((value: string) => normaliseAddress(value) === value, {
    expected: "a lower-case email address",
  }),
).pipe(Schema.brand("EmailAddress"));

export type EmailAddress = typeof EmailAddress.Type;

/** Brands a canonical address; throws when it is not one. */
export const toEmailAddress = Schema.decodeSync(EmailAddress);

/** Decodes any spelling of an address (`" <A@Acme.com> "`) to its canonical form. */
export const EmailAddressFromString = Schema.String.pipe(
  Schema.decodeTo(
    EmailAddress,
    SchemaTransformation.transform({
      decode: (input: string) => normaliseAddress(input) ?? input,
      encode: (address: string) => address,
    }),
  ),
);

/** An address with an optional display name, as in `From: "Ada" <ada@acme.com>`. */
export const NamedAddress = Schema.Struct({
  name: Schema.optional(Schema.String),
  address: EmailAddressFromString,
});

export type NamedAddress = typeof NamedAddress.Type;

/**
 * Parses one header mailbox: `Ada Lovelace <ada@acme.com>`, `"Lovelace, Ada" <ada@acme.com>` or
 * a bare `ada@acme.com`. Returns `null` when no valid address is in it.
 */
export function parseNamedAddress(input: string): NamedAddress | null {
  const trimmed = input.trim();
  const angle = /^(.*)<([^<>]*)>\s*$/.exec(trimmed);
  const canonical = normaliseAddress(angle ? (angle[2] ?? "") : trimmed);

  if (!canonical) return null;

  const address = toEmailAddress(canonical);

  const name = (angle?.[1] ?? "")
    .trim()
    .replace(/^"(.*)"$/, "$1")
    .replaceAll(/\\(.)/g, "$1")
    .trim();

  return name ? { name, address } : { address };
}

// ---------------------------------------------------------------------------------------------
// Message-IDs and conversations
// ---------------------------------------------------------------------------------------------

/**
 * The canonical form of an RFC 5322 Message-ID: `<left@right>` with no folding whitespace and
 * the domain part in lower case. The left part keeps its case (RFC 5322 makes it significant).
 * Returns `null` for an empty or malformed id, so the caller can fall back to the Gmail id.
 */
export function normaliseMessageId(input: string): string | null {
  let value = input.replaceAll(/\s+/g, "");

  if (value.startsWith("<") && value.endsWith(">")) value = value.slice(1, -1);

  const at = value.lastIndexOf("@");

  if (at <= 0 || at === value.length - 1 || /[<>]/.test(value)) return null;

  return `<${value.slice(0, at)}@${value.slice(at + 1).toLowerCase()}>`;
}

/** A canonical Message-ID (the output of {@link normaliseMessageId}). */
export const MessageId = Schema.String.check(
  Schema.makeFilter((value: string) => normaliseMessageId(value) === value, {
    expected: "a normalised Message-ID like <id@host>",
  }),
).pipe(Schema.brand("MessageId"));

export type MessageId = typeof MessageId.Type;

/**
 * All Message-IDs in a `References` or `In-Reply-To` header, normalised, in header order and
 * without duplicates. Malformed tokens are skipped.
 */
export function parseMessageIds(header: string | null | undefined): string[] {
  if (!header) return [];

  const tokens = header.includes("<")
    ? (header.replaceAll(/\s+/g, "").match(/<[^<>]*>/g) ?? [])
    : header.split(/\s+/);

  const ids: string[] = [];

  for (const token of tokens) {
    const id = normaliseMessageId(token);

    if (id && !ids.includes(id)) ids.push(id);
  }

  return ids;
}

export interface ThreadHeaders {
  readonly messageId: string;
  readonly inReplyTo?: string | null;
  readonly references?: string | null;
}

/**
 * The conversation key: the root Message-ID of the thread. That is the first id in `References`,
 * else the first in `In-Reply-To`, else the message's own id. Returns `null` when the message
 * has no valid id of its own and no parent.
 */
export function conversationKey(headers: ThreadHeaders): string | null {
  return (
    parseMessageIds(headers.references)[0] ??
    parseMessageIds(headers.inReplyTo)[0] ??
    normaliseMessageId(headers.messageId)
  );
}

/**
 * The parents a message names (`In-Reply-To` then `References`), so the sync worker can log a
 * reply to a thread that is already logged.
 */
export function parentMessageIds(headers: ThreadHeaders): string[] {
  const own = normaliseMessageId(headers.messageId);
  const ids = [...parseMessageIds(headers.inReplyTo), ...parseMessageIds(headers.references)];

  return [...new Set(ids)].filter((id) => id !== own);
}

/** The `References` header for a reply: the parent's references, then the parent's id. */
export function replyReferences(parent: ThreadHeaders): string[] {
  const parentId = normaliseMessageId(parent.messageId);
  const ids = parseMessageIds(parent.references);

  if (ids.length === 0) ids.push(...parseMessageIds(parent.inReplyTo));

  if (parentId && !ids.includes(parentId)) ids.push(parentId);

  return ids;
}

// ---------------------------------------------------------------------------------------------
// Never-log list
// ---------------------------------------------------------------------------------------------

/** HubSpot keeps at most 500 entries in each list (personal and workspace). */
export const NEVER_LOG_LIMIT = 500;

export type NeverLogPatternResult = { ok: true; pattern: string } | { ok: false; message: string };

/**
 * Normalises one never-log entry: an exact address (`name@acme.com`) or a whole domain
 * (`*@acme.com`). A bare `acme.com` or `@acme.com` reads as the whole domain.
 */
export function normaliseNeverLogPattern(input: string): NeverLogPatternResult {
  const trimmed = input.trim().toLowerCase();

  if (!trimmed) return { ok: false, message: "Enter an email address or domain" };

  const domain = trimmed.startsWith("*@")
    ? trimmed.slice(2)
    : trimmed.startsWith("@")
      ? trimmed.slice(1)
      : trimmed.includes("@")
        ? null
        : trimmed;

  if (domain !== null) {
    return normaliseAddress(`x@${domain}`)
      ? { ok: true, pattern: `*@${domain}` }
      : { ok: false, message: "Enter a valid domain, like *@acme.com" };
  }

  const address = normaliseAddress(trimmed);

  return address
    ? { ok: true, pattern: address }
    : { ok: false, message: "Enter a valid email address, like name@acme.com" };
}

/** A canonical never-log entry (the output of {@link normaliseNeverLogPattern}). */
export const NeverLogPattern = Schema.String.check(
  Schema.makeFilter(
    (value: string) => {
      const result = normaliseNeverLogPattern(value);

      return result.ok && result.pattern === value;
    },
    { expected: "an email address or *@domain" },
  ),
);

/**
 * True when the address is on the never-log list: it equals an exact entry, or its domain equals
 * a `*@domain` entry. Case-insensitive. A `*@acme.com` entry does not cover `sub.acme.com`.
 * An invalid address is never listed.
 */
export function isNeverLogged(address: string, patterns: Iterable<string>) {
  const canonical = normaliseAddress(address);

  if (!canonical) return false;

  const domain = `*@${addressDomain(canonical)}`;

  for (const entry of patterns) {
    const result = normaliseNeverLogPattern(entry);

    if (result.ok && (result.pattern === canonical || result.pattern === domain)) return true;
  }

  return false;
}

/**
 * The addresses that may still log: canonical, deduplicated and not on the list. An email with
 * several recipients still logs to the ones that are not listed (HubSpot does the same).
 */
export function loggableAddresses(addresses: Iterable<string>, patterns: readonly string[]) {
  const out: string[] = [];

  for (const address of addresses) {
    const canonical = normaliseAddress(address);

    if (canonical && !out.includes(canonical) && !isNeverLogged(canonical, patterns)) {
      out.push(canonical);
    }
  }

  return out;
}

// ---------------------------------------------------------------------------------------------
// Owner attribution
// ---------------------------------------------------------------------------------------------

/** A CRM user and every address that counts as theirs: connected, login and alias addresses. */
export interface MailUser {
  readonly userId: string;
  readonly addresses: readonly string[];
}

export interface AttributionInput {
  /** Every party on the email: From, To and Cc. */
  readonly participants: readonly string[];
  /** The workspace's users with their addresses. */
  readonly users: readonly MailUser[];
  /** The owner of the contact the email logs to, when it has one. */
  readonly contactOwnerId?: string | null;
}

/**
 * The user who gets credit for an email (HubSpot rules):
 *
 * 1. One user on the email: that user.
 * 2. More than one user: the contact owner.
 *
 * When no user is on the email, or several are and the contact has no owner, the result is
 * `null`; the caller then keeps the mailbox owner.
 */
export function attributeOwner({
  participants,
  users,
  contactOwnerId,
}: AttributionInput): string | null {
  const parties = new Set(participants.map(normaliseAddress).filter((a) => a !== null));
  const onEmail = new Set<string>();

  for (const user of users) {
    if (user.addresses.some((address) => parties.has(normaliseAddress(address) ?? ""))) {
      onEmail.add(user.userId);
    }
  }

  if (onEmail.size === 1) return [...onEmail][0] ?? null;

  if (onEmail.size > 1) return contactOwnerId ?? null;

  return null;
}

// ---------------------------------------------------------------------------------------------
// Record associations
// ---------------------------------------------------------------------------------------------

/**
 * Which records a logged email associates to, beyond its contacts (HubSpot's activity
 * association setting). The default is the primary company plus the most recent open deals.
 */
export const ASSOCIATION_POLICIES = [
  "primary_company_and_open_deals",
  "primary_company",
  "none",
] as const;

export const AssociationPolicy = Schema.Literals(ASSOCIATION_POLICIES);

export type AssociationPolicy = (typeof ASSOCIATION_POLICIES)[number];

export const DEFAULT_ASSOCIATION_POLICY: AssociationPolicy = "primary_company_and_open_deals";

/** HubSpot logs to at most the 5 most recent open deals. */
export const ASSOCIATED_DEALS_MAX = 5;

/** A deal linked to the contact (through `deal_contact`). */
export interface AssociationDeal {
  readonly id: string;
  readonly stage: string;
  readonly archivedAt: Date | string | null;
  /** When the deal was created; newer deals come first. */
  readonly createdAt: Date | string;
}

export interface AssociationContact {
  /** `contact.company_id`: the contact's primary company. */
  readonly companyId: string | null;
  readonly deals: readonly AssociationDeal[];
}

export interface Associations {
  readonly companyIds: string[];
  readonly dealIds: string[];
}

function time(value: Date | string) {
  const ms = new Date(value).getTime();

  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * The companies and deals an email to or from this contact logs to. Under the default policy:
 * the contact's primary company, plus its open, unarchived deals, newest first, at most
 * {@link ASSOCIATED_DEALS_MAX}.
 */
export function associationsFor(
  contact: AssociationContact,
  policy: AssociationPolicy = DEFAULT_ASSOCIATION_POLICY,
): Associations {
  if (policy === "none") return { companyIds: [], dealIds: [] };

  const companyIds = contact.companyId ? [contact.companyId] : [];

  if (policy === "primary_company") return { companyIds, dealIds: [] };

  const dealIds = contact.deals
    .filter((deal) => deal.archivedAt === null && isOpenStage(deal.stage))
    .toSorted((a, b) => time(b.createdAt) - time(a.createdAt) || a.id.localeCompare(b.id))
    .map((deal) => deal.id)
    .filter((id, index, ids) => ids.indexOf(id) === index)
    .slice(0, ASSOCIATED_DEALS_MAX);

  return { companyIds, dealIds };
}

// ---------------------------------------------------------------------------------------------
// Send limits
// ---------------------------------------------------------------------------------------------

/** `gmail`: a free consumer account. `workspace`: a Google Workspace account. */
export const MAIL_ACCOUNT_KINDS = ["gmail", "workspace"] as const;

export const MailAccountKind = Schema.Literals(MAIL_ACCOUNT_KINDS);

export type MailAccountKind = (typeof MAIL_ACCOUNT_KINDS)[number];

/** The send limit counts sends in a rolling 24-hour window. */
export const SEND_LIMIT_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * One-to-one sends allowed per mailbox in the rolling window. These are HubSpot's limits:
 * 350 for free Gmail, 1,000 for Workspace (Google allows 2,000; the margin keeps the mailbox
 * clear of Google's own block).
 */
export function sendLimitFor(kind: MailAccountKind) {
  return kind === "workspace" ? 1000 : 350;
}

/**
 * The account kind from the Google id token: a Workspace account has a hosted domain (`hd`)
 * claim; a free Gmail account has none.
 */
export function accountKindFor(hostedDomain: string | null | undefined): MailAccountKind {
  return hostedDomain?.trim() ? "workspace" : "gmail";
}

// ---------------------------------------------------------------------------------------------
// Stored values (the text columns of `mailbox`, `email_message` and `outbound_email`)
// ---------------------------------------------------------------------------------------------

/**
 * `active`: it syncs and sends. `needs_reconnect`: the grant was revoked or lost a Gmail scope,
 * so the member must sign in with Google again. `paused`: sync is stopped on purpose.
 */
export const MAILBOX_STATUSES = ["active", "needs_reconnect", "paused", "disconnected"] as const;

export const MailboxStatus = Schema.Literals(MAILBOX_STATUSES);

export type MailboxStatus = (typeof MAILBOX_STATUSES)[number];

/** Seen from the workspace: `outbound` when a member sent it. */
export const EMAIL_DIRECTIONS = ["inbound", "outbound"] as const;

export const EmailDirection = Schema.Literals(EMAIL_DIRECTIONS);

export type EmailDirection = (typeof EMAIL_DIRECTIONS)[number];

/**
 * `unknown`: the send may have reached Gmail but the result was lost. A person resolves it; it
 * is never sent again on its own.
 */
export const OUTBOUND_EMAIL_STATUSES = ["draft", "sending", "sent", "failed", "unknown"] as const;

export const OutboundEmailStatus = Schema.Literals(OUTBOUND_EMAIL_STATUSES);

export type OutboundEmailStatus = (typeof OUTBOUND_EMAIL_STATUSES)[number];

// ---------------------------------------------------------------------------------------------
// Gmail access through Google sign-in (ADR 0041)
// ---------------------------------------------------------------------------------------------

export * from "./access.ts";
