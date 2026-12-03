import { GMAIL_READONLY_SCOPE, normaliseMessageId } from "@comp/core/email";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { createGmailClient, GmailError, type GmailClient } from "@comp/mail/gmail";
import type { ParsedMail } from "@comp/mail/mime";
import { Context, Effect, Layer } from "effect";
import type { SqlPool, SqlQuery } from "./mail-db.ts";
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

interface Placement {
  contact_id: string | null;
  company_id: string | null;
  deal_id: string | null;
  thread_id: string;
  visibility: string;
  message_id: string | null;
}

interface Match extends Placement {
  person_id: string | null;
  has_body: boolean;
}

/** Shared by both queries: $1 workspace, $2 user, $3 mailbox, $4 references, $5 Gmail thread,
 * $6 Gmail message, $7 readable scopes. `person` is supplied by each query. */
const parent = `parent AS (SELECT a.* FROM (
    SELECT e.activity_id,e.sent_at FROM email_message e WHERE e.workspace_id=$1 AND e.message_id=ANY($4)
    UNION ALL
    SELECT e.activity_id,e.sent_at FROM mailbox_message loc
      JOIN email_message e ON e.id=loc.email_message_id AND e.workspace_id=loc.workspace_id
      WHERE loc.workspace_id=$1 AND loc.mailbox_id=$3 AND loc.gmail_thread_id=$5) e
  JOIN activity a ON a.id=e.activity_id AND a.workspace_id=$1 ORDER BY e.sent_at DESC LIMIT 1)`;

const placement = (
  columns: string,
) => `SELECT COALESCE(p.contact_id,c.id) contact_id,COALESCE(p.company_id,c.company_id) company_id,p.deal_id,
    COALESCE(p.email_thread_id,$5) thread_id,COALESCE(s.mail_body_visibility,'all') visibility,loc.email_message_id message_id${columns}
  FROM mailbox b JOIN member m ON m."userId"=b.user_id AND m."organizationId"=$1
  LEFT JOIN workspace_setting s ON s.workspace_id=$1 LEFT JOIN parent p ON true LEFT JOIN person c ON true
  LEFT JOIN mailbox_message loc ON loc.workspace_id=$1 AND loc.mailbox_id=b.id AND loc.gmail_message_id=$6
  WHERE b.id=$3 AND b.user_id=$2 AND b.status='active' AND b.granted_scopes && $7
    AND (p.id IS NOT NULL OR c.id IS NOT NULL)
    AND NOT EXISTS(SELECT 1 FROM outbound_email d WHERE d.workspace_id=$1 AND d.mailbox_id=$3
      AND d.gmail_message_id=$6 AND d.email_message_id IS NULL)`;

function rfcId(box: string, msg: ParsedMail) {
  return normaliseMessageId(msg.messageId ?? "") ?? `<${msg.id}.${box}@gmail.invalid>`;
}

function shared(caller: AgentCaller, mailbox: string, msg: ParsedMail) {
  const refs = [msg.messageId, msg.inReplyTo, ...msg.references].flatMap((value) =>
    value ? (normaliseMessageId(value) ?? []) : [],
  );

  return [caller.workspaceId, caller.userId, mailbox, refs, msg.threadId, msg.id, readableScopes];
}

/** The full match: participants ($8) against members, the mailbox, never-log rules and contacts. */
async function matchMail(db: SqlQuery, caller: AgentCaller, mailbox: string, msg: ParsedMail) {
  const participants = [
    msg.from?.email,
    ...msg.to.map((a) => a.email),
    ...msg.cc.map((a) => a.email),
  ].filter(Boolean);

  const {
    rows: [match],
  } = await db.query<Match>(
    `WITH eligible AS (SELECT lower(addr) addr FROM unnest($8::text[]) addr
       WHERE NOT EXISTS (SELECT 1 FROM member m JOIN "user" u ON u.id=m."userId"
         WHERE m."organizationId"=$1 AND lower(u.email)=lower(addr))
       AND NOT EXISTS(SELECT 1 FROM mailbox b WHERE b.id=$3 AND lower(b.address)=lower(addr))
       AND NOT EXISTS (SELECT 1 FROM email_never_log n WHERE n.workspace_id=$1
         AND (n.user_id IS NULL OR n.user_id=$2) AND lower(n.pattern) IN (lower(addr),'*@'||lower(split_part(addr,'@',2))))),
     ${parent},
     person AS (SELECT id,company_id FROM contact WHERE workspace_id=$1 AND archived_at IS NULL AND email IN (SELECT addr FROM eligible) ORDER BY id LIMIT 1)
     ${placement(`,c.id person_id,
       EXISTS(SELECT 1 FROM email_message e WHERE e.workspace_id=$1 AND e.message_id=$9 AND e.body_key IS NOT NULL) has_body`)}
       AND EXISTS(SELECT 1 FROM eligible)`,
    [...shared(caller, mailbox, msg), participants, rfcId(mailbox, msg)],
  );

  return match;
}

/** Under the workspace lock, re-read only what another sync can write: the thread's activity
 * and this message's placement. The contact ($8) comes from the full match, re-read by key. */
async function placeMail(
  db: SqlQuery,
  caller: AgentCaller,
  mailbox: string,
  msg: ParsedMail,
  person: string | null,
) {
  const {
    rows: [match],
  } = await db.query<Placement>(
    `WITH ${parent},
     person AS (SELECT id,company_id FROM contact WHERE workspace_id=$1 AND id=$8 AND archived_at IS NULL)
     ${placement("")}`,
    [...shared(caller, mailbox, msg), person],
  );

  return match;
}

/** Writes the activity, message and placement; returns the message's body key, or undefined
 * when the message no longer matches. */
async function writeMail(
  pool: SqlPool,
  caller: AgentCaller,
  box: string,
  msg: ParsedMail & { from: NonNullable<ParsedMail["from"]> },
  person: string | null,
  id: string,
  upload: string | null,
) {
  const db = await pool.connect();

  try {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [caller.workspaceId]);
    // A separate statement: in READ COMMITTED it sees what the previous lock holder committed.
    const match = await placeMail(db, caller, box, msg, person);

    if (!match) {
      await db.query("COMMIT");

      return undefined;
    }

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

    const rfc = rfcId(box, msg);

    if (match.message_id)
      await db.query(
        "UPDATE email_message SET message_id=$3 WHERE workspace_id=$1 AND id=$2 AND NOT EXISTS(SELECT 1 FROM email_message WHERE workspace_id=$1 AND message_id=$3 AND id<>$2)",
        [workspace, match.message_id, rfc],
      );

    // An existing message keeps its id and any body it already has.
    const {
      rows: [email],
    } = await db.query<{ id: string; body_key: string | null }>(
      `INSERT INTO email_message(id,workspace_id,message_id,direction,from_address,to_addresses,cc_addresses,subject,sent_at,owner_user_id,activity_id,has_attachments,body_key)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT(workspace_id,message_id)
        DO UPDATE SET updated_at=now(),body_key=COALESCE(email_message.body_key,EXCLUDED.body_key) RETURNING id,body_key`,
      [
        id,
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
        match.visibility === "redacted" ? null : upload,
      ],
    );

    if (!email) throw new Error("Failed to record email message.");

    await db.query(
      `INSERT INTO mailbox_message(mailbox_id,workspace_id,gmail_message_id,gmail_thread_id,email_message_id)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(mailbox_id,gmail_message_id,workspace_id) DO UPDATE SET email_message_id=EXCLUDED.email_message_id`,
      [box, workspace, msg.id, msg.threadId, email.id],
    );
    await db.query("COMMIT");

    return email.body_key;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

/** The body is uploaded before the transaction, so S3 never runs under the workspace lock. An
 * upload the row did not take (no longer matched, redacted meanwhile, or another sync stored the
 * message first) is deleted; its key names an id no row has, so it is unreachable until then. */
async function storeMail(
  pool: SqlPool,
  bodies: BodyStore,
  caller: AgentCaller,
  box: string,
  msg: ParsedMail,
  match: Match,
) {
  const { from } = msg;

  if (!from) return;

  const id = createId(ID_PREFIXES.email_message);

  const upload =
    !match.has_body && match.visibility !== "redacted" && (msg.text !== null || msg.html !== null)
      ? `mail/${caller.workspaceId}/${id}`
      : null;

  if (upload) await bodies.put(upload, { text: msg.text, html: msg.html });

  let kept: string | null | undefined;

  try {
    kept = await writeMail(pool, caller, box, { ...msg, from }, match.person_id, id, upload);
  } catch (error) {
    // The write's error is the one to report; a body left behind is private and unreferenced.
    if (upload) await Promise.allSettled([bodies.delete(upload)]);
    throw error;
  }

  if (upload && kept !== upload) await bodies.delete(upload);
}

export function makeMailSync(
  pool: SqlPool,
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

              return { mode: match.visibility === "redacted" ? "metadata" : "full", match };
            },
            (msg, match) => storeMail(pool, bodies, caller, box.id, msg, match),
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
  "@comp/api/MailSync",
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
