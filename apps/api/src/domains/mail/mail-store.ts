/**
 * The port for the mail tables (ADR 0062): messages and their bodies' keys, drafts and sends,
 * and what a mailbox sync matches and writes. Every call is scoped by the caller's workspace and
 * membership. `mail-store-pg.ts` is the Postgres adapter.
 */
import type { GmailSent } from "@comp/mail/gmail";
import type { ParsedMail } from "@comp/mail/mime";
import { Context, Effect, Layer } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import { Postgres } from "../../platform/postgres.ts";
import type { AgentCaller } from "../memory/memory.ts";
import { pgMailStore } from "./mail-store-pg.ts";

/** A message the caller may read, with its stored body or its sent draft's text. */
export interface BodyRow {
  readonly id: string;
  readonly body_key: string | null;
  readonly text: string | null;
  readonly html: string | null;
}

export interface DraftView {
  revision: string;
  id: string;
  to: string[];
  cc: string[];
  subject: string;
  text: string;
  status: string;
  replyToId: string | null;
  recordId: string | null;
  recordKind: string | null;
}

/** A draft as a save writes it, already checked. */
export interface DraftValues {
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly subject: string;
  readonly text: string;
  readonly replyToId: string | null;
  readonly recordKind: string | null;
  readonly recordId: string | null;
  readonly expectedRevision: string | null;
}

/** A draft about to be sent, with its sender's mailbox and the message it replies to. */
export interface OutboundDraft {
  revision: string;
  saved_revision: string;
  status: string;
  sender: string;
  account_id: string;
  mailbox_id: string;
  granted_scopes: string[];
  mailbox_status: string;
  mailbox_revision: string;
  to_addresses: string[];
  cc_addresses: string[];
  subject: string;
  text: string | null;
  html: string | null;
  in_reply_to_id: string | null;
  parent_message_id: string | null;
  thread_id: string | null;
  parent_subject: string | null;
  parent_gmail_id: string | null;
  gmail_message_id: string | null;
}

/** What a recorded delivery committed. */
export interface Delivery {
  readonly txid: number;
  readonly logged: boolean;
  readonly keepBody: boolean;
}

/** One of the caller's readable mailboxes in the workspace, with its sync cursor. */
export interface SyncMailbox {
  id: string;
  account_id: string;
  revision: string;
  history_id: string | null;
}

export interface Placement {
  contact_id: string | null;
  company_id: string | null;
  deal_id: string | null;
  thread_id: string;
  visibility: string;
  message_id: string | null;
}

/** A message the full match logs: where it goes, its contact and whether it has a body. */
export interface MailMatch extends Placement {
  person_id: string | null;
  has_body: boolean;
}

/** A message a sync writes: from a sender, received at `sentAt`. */
export interface IncomingMail {
  readonly message: ParsedMail & { readonly from: NonNullable<ParsedMail["from"]> };
  readonly sentAt: Date;
  /** The contact the full match found, re-read by key under the lock. */
  readonly person: string | null;
  /** The new message's id, used when no row has the message yet. */
  readonly id: string;
  /** The body uploaded for it, if any. */
  readonly upload: string | null;
}

type Call<A> = Effect.Effect<A, StoreError>;

export interface MailStoreService {
  readonly bodies: (caller: AgentCaller, ids: readonly string[]) => Call<readonly BodyRow[]>;
  /** Creates a reply draft to the conversation's latest message; false when there is none. */
  readonly replyDraft: (caller: AgentCaller, id: string, activityId: string) => Call<boolean>;
  readonly draft: (caller: AgentCaller, id: string) => Call<DraftView | undefined>;
  /** Saves a draft; the new revision, or null when it changed or is no longer a draft. */
  readonly saveDraft: (caller: AgentCaller, id: string, values: DraftValues) => Call<string | null>;
  readonly outbound: (caller: AgentCaller, id: string) => Call<OutboundDraft | undefined>;
  /** Claims a draft for sending; false when it or its access changed. */
  readonly claim: (
    caller: AgentCaller,
    id: string,
    mailboxId: string,
    revision: string,
  ) => Call<boolean>;
  readonly resetClaim: (id: string) => Call<void>;
  readonly markFailed: (id: string, status: "unknown" | "failed", message: string) => Call<void>;
  /** After Google refused the tokens: the mailbox needs reconnecting, unless it changed. */
  readonly sendNeedsReconnect: (mailboxId: string, revision: string) => Call<void>;
  readonly recordDelivery: (id: string, receipt: GmailSent, messageId: string) => Call<Delivery>;
  readonly mailboxes: (caller: AgentCaller) => Call<readonly SyncMailbox[]>;
  readonly match: (
    caller: AgentCaller,
    mailbox: string,
    message: ParsedMail,
  ) => Call<MailMatch | undefined>;
  /** Writes one message; its body key, or undefined when it no longer matches. */
  readonly write: (
    caller: AgentCaller,
    mailbox: string,
    mail: IncomingMail,
  ) => Call<string | null | undefined>;
  readonly syncNeedsReconnect: (mailboxId: string, revision: string) => Call<void>;
  /** Moves the mailbox's cursor, unless another sync moved it from `previous` first. */
  readonly saveCursor: (
    mailboxId: string,
    workspaceId: string,
    historyId: string,
    previous: string | null,
  ) => Call<void>;
}

export class MailStore extends Context.Service<MailStore, MailStoreService>()(
  "@comp/api/mail/MailStore",
) {
  static readonly layer = Layer.effect(
    MailStore,
    Effect.gen(function* () {
      return pgMailStore(yield* Postgres);
    }),
  );
}
