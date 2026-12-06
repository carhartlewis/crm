/** The Postgres side of a send: the draft, its claim, and the delivery it records. */
import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { GmailSent } from "@comp/mail/gmail";
import { storeCall } from "../../platform/failures.ts";
import type { SqlQuery } from "./mail-db-pg.ts";
import type { Delivery, MailStoreService, OutboundDraft } from "./mail-store.ts";

/** Commit the provider receipt, record activity and placement together. An unlogged send
 * still gets its receipt. Resolve the selected record and never-log rules at commit time. */
async function recordDelivery(
  db: SqlQuery,
  id: string,
  receipt: GmailSent,
  messageId: string,
): Promise<Delivery> {
  const {
    rows: [row],
  } = await db.query<{ txid: string; logged: boolean; keep_body: boolean }>(
    `
    WITH sent AS (
      SELECT d.*, b.address FROM outbound_email d JOIN mailbox b ON b.id=d.mailbox_id WHERE d.id=$1
    ), linked AS (
      SELECT s.*, COALESCE(c.company_id, deal.company_id, co.id) AS company_id,
        c.id AS contact_id,deal.id AS deal_id
      FROM sent s
      JOIN member m ON m."organizationId"=s.workspace_id AND m."userId"=s.created_by_id
      LEFT JOIN contact c ON s.record_kind='contact' AND c.id=s.record_id AND c.workspace_id=s.workspace_id
      LEFT JOIN deal ON s.record_kind='deal' AND deal.id=s.record_id AND deal.workspace_id=s.workspace_id
      LEFT JOIN company co ON s.record_kind='company' AND co.id=s.record_id AND co.workspace_id=s.workspace_id
      WHERE COALESCE(c.id,deal.id,co.id) IS NOT NULL AND EXISTS (
        SELECT 1 FROM unnest(s.to_addresses || s.cc_addresses) addr WHERE lower(addr) <> lower(s.address)
        AND NOT EXISTS (SELECT 1 FROM email_never_log n WHERE n.workspace_id=s.workspace_id
          AND (n.user_id IS NULL OR n.user_id=s.created_by_id)
          AND lower(n.pattern) IN (lower(addr),'*@'||lower(split_part(addr,'@',2))))
      )
    ), logged AS (
      INSERT INTO activity(id,workspace_id,type,source,subject,occurred_at,created_by_id,
        company_id,contact_id,deal_id,email_thread_id,meta)
      SELECT $5,workspace_id,'email','email',subject,now(),created_by_id,
        company_id,contact_id,deal_id,$3,jsonb_build_object('direction','outbound','googleMail',true) FROM linked
      ON CONFLICT(workspace_id,email_thread_id) DO UPDATE SET subject=EXCLUDED.subject,
        meta=COALESCE(activity.meta,'{}'::jsonb)||EXCLUDED.meta,occurred_at=GREATEST(activity.occurred_at,EXCLUDED.occurred_at),updated_at=now()
      RETURNING id,workspace_id,company_id,contact_id,deal_id,occurred_at
    ), message AS (
      INSERT INTO email_message (id,workspace_id,message_id,direction,from_address,to_addresses,cc_addresses,
        subject,sent_at,owner_user_id,activity_id)
      SELECT $6,s.workspace_id,$4,'outbound',s.address,s.to_addresses,s.cc_addresses,s.subject,now(),s.created_by_id,a.id
      FROM linked s JOIN logged a ON a.workspace_id=s.workspace_id
      ON CONFLICT(workspace_id,message_id) DO UPDATE SET activity_id=EXCLUDED.activity_id RETURNING id,workspace_id
    ), placement AS (
      INSERT INTO mailbox_message(mailbox_id,workspace_id,gmail_message_id,gmail_thread_id,email_message_id)
      SELECT s.mailbox_id,s.workspace_id,$2,$3,m.id FROM sent s JOIN message m ON m.workspace_id=s.workspace_id
      ON CONFLICT(mailbox_id,gmail_message_id,workspace_id) DO NOTHING
    ), touch_contact AS (
      UPDATE contact c SET last_activity_at=GREATEST(c.last_activity_at,l.occurred_at),updated_at=now()
      FROM logged l WHERE c.id=l.contact_id AND c.workspace_id=l.workspace_id
    ), touch_company AS (
      UPDATE company c SET last_activity_at=GREATEST(c.last_activity_at,l.occurred_at),updated_at=now()
      FROM logged l WHERE c.id=l.company_id AND c.workspace_id=l.workspace_id
    ), touch_deal AS (
      UPDATE deal d SET last_activity_at=GREATEST(d.last_activity_at,l.occurred_at),updated_at=now()
      FROM logged l WHERE d.id=l.deal_id AND d.workspace_id=l.workspace_id
    )
    UPDATE outbound_email SET text=CASE WHEN COALESCE((SELECT mail_body_visibility FROM workspace_setting WHERE workspace_id=outbound_email.workspace_id),'all')='redacted' THEN NULL ELSE text END,
      html=CASE WHEN COALESCE((SELECT mail_body_visibility FROM workspace_setting WHERE workspace_id=outbound_email.workspace_id),'all')='redacted' THEN NULL ELSE html END,
      status='sent',gmail_message_id=$2,gmail_thread_id=$3,
      email_message_id=(SELECT id FROM message),sent_at=now(),updated_at=now(),error=NULL WHERE id=$1
      RETURNING pg_current_xact_id()::xid::text AS txid,email_message_id IS NOT NULL AS logged,text IS NOT NULL AS keep_body
  `,
    [
      id,
      receipt.id,
      receipt.threadId,
      messageId,
      createId(ID_PREFIXES.activity),
      createId(ID_PREFIXES.email_message),
    ],
  );

  if (!row) throw new Error("The outbound email disappeared before delivery was recorded.");

  return { txid: Number(row.txid), logged: row.logged, keepBody: row.keep_body };
}

export function pgMailSend(
  db: SqlQuery,
): Pick<
  MailStoreService,
  "outbound" | "claim" | "resetClaim" | "markFailed" | "sendNeedsReconnect" | "recordDelivery"
> {
  return {
    outbound: (caller, id) =>
      storeCall("mail.outbound", async () => {
        const {
          rows: [draft],
        } = await db.query<OutboundDraft>(
          `SELECT d.*, d.updated_at::text AS saved_revision,d.xmin::text AS revision, b.address AS sender, b.id AS mailbox_id,
          b.account_id,b.updated_at::text AS mailbox_revision,b.status AS mailbox_status,b.granted_scopes,p.message_id AS parent_message_id,
          p.subject AS parent_subject,loc.gmail_message_id AS parent_gmail_id,loc.gmail_thread_id AS thread_id FROM outbound_email d
          JOIN member m ON m."organizationId"=d.workspace_id AND m."userId"=d.created_by_id
          LEFT JOIN LATERAL (SELECT * FROM mailbox WHERE user_id=m."userId"
             AND (d.mailbox_id IS NULL OR id=d.mailbox_id) ORDER BY updated_at DESC,id LIMIT 1) b ON true
          LEFT JOIN email_message p ON p.id=d.in_reply_to_id AND p.workspace_id=d.workspace_id
          LEFT JOIN mailbox_message loc ON loc.email_message_id=p.id AND loc.workspace_id=d.workspace_id AND loc.mailbox_id=b.id
          WHERE d.id=$1 AND d.workspace_id=$2 AND d.created_by_id=$3`,
          [id, caller.workspaceId, caller.userId],
        );

        return draft;
      }),
    // Claim after token refresh. Only one caller can cross the network boundary for a draft.
    claim: (caller, id, mailboxId, revision) =>
      storeCall("mail.claim", async () => {
        const claimed = await db.query(
          `UPDATE outbound_email d SET status='sending',mailbox_id=$4,updated_at=now()
          WHERE id=$1 AND workspace_id=$2 AND created_by_id=$3 AND status='draft'
          AND EXISTS(SELECT 1 FROM member WHERE "organizationId"=$2 AND "userId"=$3)
          AND EXISTS(SELECT 1 FROM mailbox WHERE id=$4 AND user_id=$3 AND status IN ('active','paused'))
          AND d.xmin::text=$5`,
          [id, caller.workspaceId, caller.userId, mailboxId, revision],
        );

        return Boolean(claimed.rowCount);
      }),
    resetClaim: (id) =>
      storeCall("mail.resetClaim", async () => {
        await db.query(
          "UPDATE outbound_email SET status='draft',updated_at=now() WHERE id=$1 AND status='sending'",
          [id],
        );
      }),
    markFailed: (id, status, message) =>
      storeCall("mail.markFailed", async () => {
        await db.query(
          "UPDATE outbound_email SET status=$2,error=$3,updated_at=now() WHERE id=$1",
          [id, status, message],
        );
      }),
    sendNeedsReconnect: (mailboxId, revision) =>
      storeCall("mail.sendNeedsReconnect", async () => {
        await db.query(
          "UPDATE mailbox SET status='needs_reconnect',updated_at=now() WHERE id=$1 AND updated_at=$2",
          [mailboxId, revision],
        );
      }),
    recordDelivery: (id, receipt, messageId) =>
      storeCall("mail.recordDelivery", () => recordDelivery(db, id, receipt, messageId)),
  };
}
