/** The Postgres side of drafts: reply, read and save, each checked against the caller. */
import { storeCall } from "../../platform/failures.ts";
import type { SqlQuery } from "./mail-db-pg.ts";
import type { DraftView, MailStoreService } from "./mail-store.ts";

export function pgMailDrafts(
  db: SqlQuery,
): Pick<MailStoreService, "replyDraft" | "draft" | "saveDraft"> {
  return {
    replyDraft: (caller, id, activityId) =>
      storeCall("mail.replyDraft", async () => {
        const result = await db.query(
          `INSERT INTO outbound_email
          (id,workspace_id,created_by_id,mailbox_id,in_reply_to_id,record_kind,record_id,to_addresses,cc_addresses,subject,text)
          SELECT $1,e.workspace_id,$2,b.id,e.id,
            CASE WHEN a.deal_id IS NOT NULL THEN 'deal' WHEN a.contact_id IS NOT NULL THEN 'contact' ELSE 'company' END,
            COALESCE(a.deal_id,a.contact_id,a.company_id),
            CASE WHEN lower(e.from_address)=lower(b.address) THEN e.to_addresses ELSE ARRAY[e.from_address] END,
            ARRAY[]::text[],CASE WHEN lower(e.subject) LIKE 're:%' THEN e.subject ELSE 'Re: '||e.subject END,''
          FROM email_message e JOIN activity a ON a.id=e.activity_id AND a.workspace_id=e.workspace_id
          JOIN mailbox_message loc ON loc.email_message_id=e.id AND loc.workspace_id=e.workspace_id
          JOIN mailbox b ON b.id=loc.mailbox_id AND b.user_id=$2
          JOIN member m ON m."userId"=$2 AND m."organizationId"=e.workspace_id
          WHERE e.workspace_id=$3 AND e.activity_id=$4 ORDER BY e.sent_at DESC,e.id DESC LIMIT 1`,
          [id, caller.userId, caller.workspaceId, activityId],
        );

        return Boolean(result.rowCount);
      }),
    draft: (caller, id) =>
      storeCall("mail.draft", async () => {
        const {
          rows: [draft],
        } = await db.query<DraftView>(
          `SELECT d.id,d.updated_at::text AS revision,to_addresses AS "to",cc_addresses AS cc,subject,COALESCE(text,'') AS text,status,record_kind AS "recordKind",record_id AS "recordId",in_reply_to_id AS "replyToId"
           FROM outbound_email d JOIN member m ON m."organizationId"=d.workspace_id AND m."userId"=d.created_by_id
           WHERE d.id=$1 AND d.workspace_id=$2 AND d.created_by_id=$3`,
          [id, caller.workspaceId, caller.userId],
        );

        return draft;
      }),
    saveDraft: (caller, id, values) =>
      storeCall("mail.saveDraft", async () => {
        const result = await db.query<{ revision: string }>(
          `INSERT INTO outbound_email (id,workspace_id,created_by_id,to_addresses,cc_addresses,subject,text,status,in_reply_to_id,record_kind,record_id)
           SELECT $1,$2,$3,$4,$5,$6,$7,'draft',$8,$9,$10 WHERE EXISTS (
             SELECT 1 FROM member WHERE "organizationId"=$2 AND "userId"=$3
           ) AND ($8::text IS NULL OR EXISTS (
             SELECT 1 FROM mailbox_message loc JOIN mailbox b ON b.id=loc.mailbox_id
             WHERE loc.email_message_id=$8 AND loc.workspace_id=$2 AND b.user_id=$3
           )) AND ($9::text IS NULL OR EXISTS (
             SELECT 1 FROM company WHERE $9='company' AND id=$10 AND workspace_id=$2 UNION ALL
             SELECT 1 FROM contact WHERE $9='contact' AND id=$10 AND workspace_id=$2 UNION ALL
             SELECT 1 FROM deal WHERE $9='deal' AND id=$10 AND workspace_id=$2
           )) ON CONFLICT (id) DO UPDATE SET to_addresses=EXCLUDED.to_addresses,cc_addresses=EXCLUDED.cc_addresses,
           record_kind=EXCLUDED.record_kind,record_id=EXCLUDED.record_id,subject=EXCLUDED.subject,text=EXCLUDED.text,in_reply_to_id=EXCLUDED.in_reply_to_id,updated_at=GREATEST(clock_timestamp(),outbound_email.updated_at + interval '1 millisecond')
           WHERE outbound_email.workspace_id=$2 AND outbound_email.created_by_id=$3 AND outbound_email.status='draft'
           AND ($11::text IS NULL OR outbound_email.updated_at::text=$11) RETURNING updated_at::text AS revision`,
          [
            id,
            caller.workspaceId,
            caller.userId,
            values.to,
            values.cc,
            values.subject,
            values.text,
            values.replyToId,
            values.recordKind,
            values.recordId,
            values.expectedRevision,
          ],
        );

        return result.rows[0]?.revision ?? null;
      }),
  };
}
