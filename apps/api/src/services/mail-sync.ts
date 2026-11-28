import { GMAIL_READONLY_SCOPE, normaliseMessageId } from "@crm/core/email";
import { createId, ID_PREFIXES } from "@crm/core/ids";
import { createGmailClient, GmailError, type GmailClient } from "@crm/mail/gmail";
import type { ParsedMail } from "@crm/mail/mime";
import { Context, Effect, Layer } from "effect";
import type { Pool } from "pg";
import { Auth } from "./Auth.ts";
import { Postgres } from "./Postgres.ts";
import type { AgentCaller } from "./Memory.ts";
import { MailBodies, type BodyStore } from "./mail-bodies.ts";
import { syncHistory } from "./mail-history.ts";

export const readableScopes = [
  GMAIL_READONLY_SCOPE,
  "https://www.googleapis.com/auth/gmail.modify",
  "https://mail.google.com/",
];

interface Match {
  contact_id: string | null;
  company_id: string | null;
  deal_id: string | null;
  thread_id: string;
  visibility: string;
  message_id: string | null;
}

async function matchMail(
  db: Pick<Pool, "query">,
  caller: AgentCaller,
  mailbox: string,
  msg: ParsedMail,
) {
  const participants = [
    msg.from?.email,
    ...msg.to.map((a) => a.email),
    ...msg.cc.map((a) => a.email),
  ].filter(Boolean);

  const refs = [msg.messageId, msg.inReplyTo, ...msg.references].flatMap((value) =>
    value ? (normaliseMessageId(value) ?? []) : [],
  );

  const {
    rows: [match],
  } = await db.query<Match>(
    `WITH eligible AS (SELECT lower(addr) addr FROM unnest($4::text[]) addr
       WHERE NOT EXISTS (SELECT 1 FROM member m JOIN "user" u ON u.id=m."userId"
         WHERE m."organizationId"=$1 AND lower(u.email)=lower(addr))
       AND NOT EXISTS(SELECT 1 FROM mailbox b WHERE b.id=$3 AND lower(b.address)=lower(addr))
       AND NOT EXISTS (SELECT 1 FROM email_never_log n WHERE n.workspace_id=$1
         AND (n.user_id IS NULL OR n.user_id=$2) AND lower(n.pattern) IN (lower(addr),'*@'||lower(split_part(addr,'@',2))))),
     parent AS (SELECT a.* FROM email_message e JOIN activity a ON a.id=e.activity_id AND a.workspace_id=e.workspace_id
       LEFT JOIN mailbox_message loc ON loc.email_message_id=e.id AND loc.mailbox_id=$3 AND loc.workspace_id=$1
       WHERE e.workspace_id=$1 AND (e.message_id=ANY($5) OR loc.gmail_thread_id=$6) ORDER BY e.sent_at DESC LIMIT 1),
     person AS (SELECT id,company_id FROM contact WHERE workspace_id=$1 AND archived_at IS NULL AND lower(email) IN (SELECT addr FROM eligible) ORDER BY id LIMIT 1)
     SELECT COALESCE(p.contact_id,c.id) contact_id,COALESCE(p.company_id,c.company_id) company_id,p.deal_id,
       COALESCE(p.email_thread_id,$6) thread_id, COALESCE(s.mail_body_visibility,'all') visibility,loc.email_message_id message_id
     FROM mailbox b JOIN member m ON m."userId"=b.user_id AND m."organizationId"=$1
     LEFT JOIN workspace_setting s ON s.workspace_id=$1 LEFT JOIN parent p ON true LEFT JOIN person c ON true
     LEFT JOIN mailbox_message loc ON loc.workspace_id=$1 AND loc.mailbox_id=b.id AND loc.gmail_message_id=$7
     WHERE b.id=$3 AND b.user_id=$2 AND b.status='active' AND b.granted_scopes && $8
       AND (p.id IS NOT NULL OR c.id IS NOT NULL) AND EXISTS(SELECT 1 FROM eligible)
       AND NOT EXISTS(SELECT 1 FROM outbound_email d WHERE d.workspace_id=$1 AND d.mailbox_id=$3
         AND d.gmail_message_id=$7 AND d.email_message_id IS NULL)`,
    [
      caller.workspaceId,
      caller.userId,
      mailbox,
      participants,
      refs,
      msg.threadId,
      msg.id,
      readableScopes,
    ],
  );

  return match;
}

async function storeMail(
  pool: Pool,
  bodies: BodyStore,
  caller: AgentCaller,
  box: string,
  msg: ParsedMail,
) {
  const db = await pool.connect();

  try {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [caller.workspaceId]);
    const match = await matchMail(db, caller, box, msg);

    if (match && msg.from) {
      const workspace = caller.workspaceId;
      const sent = new Date(msg.internalDate ?? msg.date ?? Date.now());
      const direction = msg.labelIds.includes("SENT") ? "outbound" : "inbound";

      const {
        rows: [activity],
      } = await db.query<{ id: string }>(
        `INSERT INTO activity(id,workspace_id,type,source,subject,occurred_at,created_by_id,contact_id,company_id,deal_id,email_thread_id,meta)
        VALUES($1,$2,'email','email',$3,$4,$5,$6,$7,$8,$9,jsonb_build_object('googleMail',true,'direction',$10::text))
        ON CONFLICT(workspace_id,email_thread_id) DO UPDATE SET occurred_at=greatest(activity.occurred_at,EXCLUDED.occurred_at),
        subject=CASE WHEN EXCLUDED.occurred_at>=activity.occurred_at THEN EXCLUDED.subject ELSE activity.subject END,updated_at=now() RETURNING id`,
        [
          createId(ID_PREFIXES.activity),
          workspace,
          msg.subject,
          sent,
          caller.userId,
          match.contact_id,
          match.company_id,
          match.deal_id,
          match.thread_id,
          direction,
        ],
      );

      if (!activity) throw new Error("Failed to record mail activity.");

      const rfc = normaliseMessageId(msg.messageId ?? "") ?? `<${msg.id}.${box}@gmail.invalid>`;

      if (match.message_id)
        await db.query(
          "UPDATE email_message SET message_id=$3 WHERE workspace_id=$1 AND id=$2 AND NOT EXISTS(SELECT 1 FROM email_message WHERE workspace_id=$1 AND message_id=$3 AND id<>$2)",
          [workspace, match.message_id, rfc],
        );

      const {
        rows: [email],
      } = await db.query<{ id: string }>(
        `INSERT INTO email_message(id,workspace_id,message_id,direction,from_address,to_addresses,cc_addresses,subject,sent_at,owner_user_id,activity_id,has_attachments)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(workspace_id,message_id) DO UPDATE SET updated_at=now() RETURNING id`,
        [
          createId(ID_PREFIXES.email_message),
          workspace,
          rfc,
          direction,
          msg.from.email,
          msg.to.map((a) => a.email),
          msg.cc.map((a) => a.email),
          msg.subject,
          sent,
          caller.userId,
          activity.id,
          msg.attachments.length > 0,
        ],
      );

      if (!email) throw new Error("Failed to record email message.");

      const key = `mail/${workspace}/${email.id}`;

      if (match.visibility !== "redacted" && (msg.text !== null || msg.html !== null)) {
        await bodies.put(key, { text: msg.text, html: msg.html });
        await db.query("UPDATE email_message SET body_key=$2 WHERE id=$1", [email.id, key]);
      }

      await db.query(
        `INSERT INTO mailbox_message(mailbox_id,workspace_id,gmail_message_id,gmail_thread_id,email_message_id)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(mailbox_id,gmail_message_id,workspace_id) DO UPDATE SET email_message_id=EXCLUDED.email_message_id`,
        [box, workspace, msg.id, msg.threadId, email.id],
      );
    }

    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

export function makeMailSync(
  pool: Pool,
  bodies: BodyStore,
  authorize: (user: string, account: string) => Promise<GmailClient>,
) {
  return async (caller: AgentCaller, expectedUser?: string) => {
    if (expectedUser && expectedUser !== caller.userId) return { logged: 0 };

    const { rows: boxes } = await pool.query<{
      id: string;
      account_id: string;
      revision: string;
      history_id: string | null;
    }>(
      `SELECT b.id,b.account_id,b.updated_at::text AS revision,c.history_id FROM mailbox b JOIN member m ON m."userId"=b.user_id AND m."organizationId"=$1
        LEFT JOIN mailbox_cursor c ON c.mailbox_id=b.id AND c.workspace_id=$1 WHERE b.user_id=$2 AND b.status='active' AND b.granted_scopes && $3 ORDER BY b.id`,
      [caller.workspaceId, caller.userId, readableScopes],
    );

    const counts = await Promise.all(
      boxes.map(async (box) => {
        const gmail = await authorize(caller.userId, box.account_id);

        let result;

        try {
          result = await syncHistory(
            gmail,
            box.history_id,
            async (msg) => {
              const match = await matchMail(pool, caller, box.id, msg);

              if (!match) return null;

              return match.visibility === "redacted" ? "metadata" : "full";
            },
            (msg) => storeMail(pool, bodies, caller, box.id, msg),
          );
        } catch (error) {
          if (
            error instanceof GmailError &&
            (error.reason === "unauthorized" || error.reason === "insufficient_scope")
          ) {
            await pool.query(
              "UPDATE mailbox SET status='needs_reconnect',updated_at=now() WHERE id=$1 AND status='active' AND updated_at=$2",
              [box.id, box.revision],
            );
          }

          throw error;
        }

        await pool.query(
          `INSERT INTO mailbox_cursor(mailbox_id,workspace_id,history_id,synced_at) VALUES($1,$2,$3,now())
        ON CONFLICT(mailbox_id,workspace_id) DO UPDATE SET history_id=EXCLUDED.history_id,synced_at=now() WHERE mailbox_cursor.history_id=$4`,
          [box.id, caller.workspaceId, result.historyId, box.history_id],
        );

        return result.logged;
      }),
    );

    return { logged: counts.reduce((sum, count) => sum + count, 0) };
  };
}

export class MailSync extends Context.Service<MailSync, ReturnType<typeof makeMailSync>>()(
  "@crm/api/MailSync",
) {
  static readonly layer = Layer.effect(
    MailSync,
    Effect.gen(function* () {
      const auth = yield* Auth;

      return makeMailSync(yield* Postgres, yield* MailBodies, async (user, account) =>
        createGmailClient({ accessToken: (await auth.googleTokens(user, account)).accessToken }),
      );
    }),
  ).pipe(Layer.provide([Auth.layer, Postgres.layer, MailBodies.layer]));
}
