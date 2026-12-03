import { recordDelivery } from "./mail-delivery.ts";
import { gmailAccess, sendLimitFor, SEND_LIMIT_WINDOW_MS } from "@comp/core/email";
import { createGmailClient, type GmailClient, type GmailSent } from "@comp/mail/gmail";
import {
  buildMimeSync,
  replyThreading,
  replySubject,
  headerValue,
  parseMessageIds,
} from "@comp/mail/mime";
import { readIdToken } from "@comp/mail/google-oauth";
import { RedisClient } from "bun";
import { Context, Effect, Layer, Redacted, Result } from "effect";
import type { Pool } from "pg";
import { AppConfig } from "../config.ts";
import { Auth } from "./Auth.ts";
import { Postgres } from "./Postgres.ts";
import type { AgentCaller } from "./Memory.ts";

interface Draft {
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

interface Dependencies {
  db: Pick<Pool, "query">;
  authorize: (
    userId: string,
    accountId: string,
  ) => Promise<{ client: Pick<GmailClient, "send" | "getMessage">; limit: number }>;
  reserve: (mailboxId: string, draftId: string, limit: number) => Promise<boolean>;
  release: (mailboxId: string, draftId: string) => Promise<void>;
}

export type SendResult =
  | {
      ok: true;
      id: string;
      gmailMessageId: string;
      txid?: number;
      logged?: boolean;
      sentEmail?: { to: string[]; cc: string[]; subject: string; text: string };
    }
  | { ok: false; message: string };

const refuse = (message: string): SendResult => ({ ok: false, message });

export function makeMailSender({ db, authorize, reserve, release }: Dependencies) {
  return async (
    caller: AgentCaller,
    id: string,
    requireReply = false,
    expectedRevision?: string,
  ): Promise<SendResult> => {
    const params = [id, caller.workspaceId, caller.userId];

    const {
      rows: [draft],
    } = await db.query<Draft>(
      `SELECT d.*, d.updated_at::text AS saved_revision,d.xmin::text AS revision, b.address AS sender, b.id AS mailbox_id,
      b.account_id,b.updated_at::text AS mailbox_revision,b.status AS mailbox_status,b.granted_scopes,p.message_id AS parent_message_id,
      p.subject AS parent_subject,loc.gmail_message_id AS parent_gmail_id,loc.gmail_thread_id AS thread_id FROM outbound_email d
      JOIN member m ON m."organizationId"=d.workspace_id AND m."userId"=d.created_by_id
      LEFT JOIN LATERAL (SELECT * FROM mailbox WHERE user_id=m."userId"
         AND (d.mailbox_id IS NULL OR id=d.mailbox_id) ORDER BY updated_at DESC,id LIMIT 1) b ON true
      LEFT JOIN email_message p ON p.id=d.in_reply_to_id AND p.workspace_id=d.workspace_id
      LEFT JOIN mailbox_message loc ON loc.email_message_id=p.id AND loc.workspace_id=d.workspace_id AND loc.mailbox_id=b.id
      WHERE d.id=$1 AND d.workspace_id=$2 AND d.created_by_id=$3`,
      params,
    );

    if (!draft) return refuse("Draft not found.");

    if (requireReply && !draft.in_reply_to_id)
      return refuse("Choose a reply draft with an original message.");

    if (draft.status === "sent" && draft.gmail_message_id)
      return { ok: true, id, gmailMessageId: draft.gmail_message_id };

    if (expectedRevision !== undefined && draft.saved_revision !== expectedRevision)
      return refuse("The draft changed. Review it before sending.");

    if (draft.status !== "draft")
      return refuse(
        "This draft has already been attempted. Check its delivery status before sending again.",
      );

    const access = gmailAccess(draft.granted_scopes ?? []);

    if (
      !draft.account_id ||
      !(draft.mailbox_status === "active" || draft.mailbox_status === "paused") ||
      (access !== "send" && access !== "send_and_read")
    )
      return refuse("Connect Google Mail with permission to send messages.");

    if (draft.in_reply_to_id && (!draft.thread_id || !draft.parent_message_id))
      return refuse("The original message is unavailable in your mailbox.");

    const messageId = `<${id}@${draft.sender.split("@")[1]}>`;

    const { client, limit } = await authorize(caller.userId, draft.account_id);
    let threading = replyThreading({ messageId: draft.parent_message_id, references: [] });

    if (draft.parent_gmail_id && access === "send_and_read") {
      const parent = await Effect.runPromise(
        client.getMessage(draft.parent_gmail_id, {
          format: "metadata",
          metadataHeaders: ["Message-ID", "In-Reply-To", "References"],
        }),
      );

      const headers = parent.payload?.headers;
      threading = replyThreading({
        messageId: headerValue(headers, "Message-ID") ?? draft.parent_message_id,
        inReplyTo: headerValue(headers, "In-Reply-To"),
        references: parseMessageIds(headerValue(headers, "References")),
      });
    }

    const raw = buildMimeSync({
      messageId,
      from: { email: draft.sender },
      to: draft.to_addresses.map((email) => ({ email })),
      cc: draft.cc_addresses.map((email) => ({ email })),
      subject: draft.parent_subject ? replySubject(draft.parent_subject) : draft.subject,
      text: draft.text ?? undefined,
      html: draft.html ?? undefined,
      ...threading,
    });

    // Claim after token refresh. Only one caller can cross the network boundary for a draft.
    const claimed = await db.query(
      `UPDATE outbound_email d SET status='sending',mailbox_id=$4,updated_at=now()
      WHERE id=$1 AND workspace_id=$2 AND created_by_id=$3 AND status='draft'
      AND EXISTS(SELECT 1 FROM member WHERE "organizationId"=$2 AND "userId"=$3)
      AND EXISTS(SELECT 1 FROM mailbox WHERE id=$4 AND user_id=$3 AND status IN ('active','paused'))
      AND d.xmin::text=$5`,
      [...params, draft.mailbox_id, draft.revision],
    );

    if (!claimed.rowCount)
      return refuse("The draft or its access changed. Review it before sending.");

    const resetClaim = () =>
      db.query(
        "UPDATE outbound_email SET status='draft',updated_at=now() WHERE id=$1 AND status='sending'",
        [id],
      );

    const admitted = await reserve(draft.mailbox_id, id, limit).catch(async (cause: unknown) => {
      await resetClaim();
      throw cause;
    });

    if (!admitted) {
      await resetClaim();

      return refuse("Your mailbox reached its rolling 24-hour send limit.");
    }

    const sent = await Effect.runPromise(
      client.send({ raw, threadId: draft.thread_id ?? undefined }).pipe(Effect.result),
    );

    if (Result.isFailure(sent)) {
      const error = sent.failure;
      const unknown = error.reason === "upstream" || error.reason === "malformed";

      const message = unknown
        ? "Delivery is uncertain. Check Google Mail before sending again."
        : "Google Mail declined the send.";

      await db.query("UPDATE outbound_email SET status=$2,error=$3,updated_at=now() WHERE id=$1", [
        id,
        unknown ? "unknown" : "failed",
        message,
      ]);

      if (error.reason === "unauthorized" || error.reason === "insufficient_scope") {
        await db.query(
          "UPDATE mailbox SET status='needs_reconnect',updated_at=now() WHERE id=$1 AND updated_at=$2",
          [draft.mailbox_id, draft.mailbox_revision],
        );
      }

      if (!unknown) await release(draft.mailbox_id, id);

      return refuse(message);
    }

    const delivered: GmailSent = sent.success;
    const stored = await recordDelivery(db, id, delivered, messageId);

    return {
      ok: true,
      id,
      gmailMessageId: delivered.id,
      ...stored,
      sentEmail:
        stored.logged && stored.keepBody && draft.text
          ? {
              to: draft.to_addresses,
              cc: draft.cc_addresses,
              subject: draft.parent_subject ? replySubject(draft.parent_subject) : draft.subject,
              text: draft.text,
            }
          : undefined,
    };
  };
}

const reserveSend = `
local t=redis.call('TIME')
local now=tonumber(t[1])*1000+math.floor(tonumber(t[2])/1000)
redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',now-tonumber(ARGV[3]))
if redis.call('ZCARD',KEYS[1])>=tonumber(ARGV[2]) then return 0 end
redis.call('ZADD',KEYS[1],now,ARGV[1])
redis.call('EXPIRE',KEYS[1],90000)
return 1`;

export class MailSender extends Context.Service<MailSender, ReturnType<typeof makeMailSender>>()(
  "@comp/api/MailSender",
) {
  static readonly layer = Layer.effect(
    MailSender,
    Effect.gen(function* () {
      const auth = yield* Auth;
      const db = yield* Postgres;
      const config = yield* AppConfig;

      const redis = yield* Effect.acquireRelease(
        Effect.sync(() => new RedisClient(Redacted.value(config.redisUrl))),
        (client) => Effect.sync(() => client.close()),
      );

      return makeMailSender({
        db,
        authorize: async (userId, accountId) => {
          const tokens = await auth.googleTokens(userId, accountId);

          const identity = tokens.idToken
            ? readIdToken(tokens.idToken, { clientId: config.googleClientId, now: Date.now() })
            : null;

          return {
            client: createGmailClient({ accessToken: tokens.accessToken }),
            limit: sendLimitFor(identity?.hostedDomain ? "workspace" : "gmail"),
          };
        },
        reserve: async (mailboxId, id, limit) =>
          (await redis.send("EVAL", [
            reserveSend,
            "1",
            `comp:mail:sent:${mailboxId}`,
            id,
            String(limit),
            String(SEND_LIMIT_WINDOW_MS),
          ])) === 1,
        release: async (mailboxId, id) => {
          await redis.send("ZREM", [`comp:mail:sent:${mailboxId}`, id]);
        },
      });
    }),
  ).pipe(Layer.provide([Auth.layer, Postgres.layer]));
}
