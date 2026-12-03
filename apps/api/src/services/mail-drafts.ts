import { Context, Effect, Layer } from "effect";
import { Postgres } from "./Postgres.ts";
import { Invalid, type MailDraftSave, NotFound } from "@comp/core/api";
import { normaliseAddress } from "@comp/core/email";
import { createId, ID_PREFIXES, isRecordId } from "@comp/core/ids";
import type { SqlQuery } from "./mail-db.ts";
import type { AgentCaller } from "./Memory.ts";

type DraftView = {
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
};

export function mailDrafts(db: SqlQuery) {
  return {
    async reply(caller: AgentCaller, activityId: string) {
      const id = createId(ID_PREFIXES.outbound_email);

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

      if (!result.rowCount)
        throw new NotFound({
          message: "This conversation is unavailable in your Google Mail account.",
        });

      return { id };
    },
    async get(caller: AgentCaller, id: string) {
      const {
        rows: [draft],
      } = await db.query<DraftView>(
        `SELECT d.id,d.updated_at::text AS revision,to_addresses AS "to",cc_addresses AS cc,subject,COALESCE(text,'') AS text,status,record_kind AS "recordKind",record_id AS "recordId",in_reply_to_id AS "replyToId"
         FROM outbound_email d JOIN member m ON m."organizationId"=d.workspace_id AND m."userId"=d.created_by_id
         WHERE d.id=$1 AND d.workspace_id=$2 AND d.created_by_id=$3`,
        [id, caller.workspaceId, caller.userId],
      );

      if (!draft) throw new NotFound({ message: "Draft not found." });

      return draft;
    },
    async save(caller: AgentCaller, id: string, input: typeof MailDraftSave.Type) {
      if (!isRecordId(ID_PREFIXES.outbound_email, id))
        throw new Invalid({ message: "Invalid draft ID." });

      const to = input.to.map(normaliseAddress);
      const cc = (input.cc ?? []).map(normaliseAddress);

      if (to.includes(null) || cc.includes(null))
        throw new Invalid({ message: "Use a valid email address for each recipient." });

      if (/[\r\n]/.test(input.subject))
        throw new Invalid({ message: "Use one line for the subject." });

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
          to,
          cc,
          input.subject,
          input.text,
          input.replyToId ?? null,
          input.record?.kind ?? null,
          input.record?.id ?? null,
          input.expectedRevision ?? null,
        ],
      );

      const saved = result.rows[0];

      if (!saved)
        throw new Invalid({
          message:
            "This draft changed or is no longer available. Reopen it to see the latest version.",
        });

      return { id, revision: saved.revision };
    },
  };
}

export class MailDrafts extends Context.Service<MailDrafts, ReturnType<typeof mailDrafts>>()(
  "@comp/api/MailDrafts",
) {
  static readonly layer = Layer.effect(MailDrafts, Effect.map(Postgres, mailDrafts)).pipe(
    Layer.provide(Postgres.layer),
  );
}
