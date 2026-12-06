/** The Postgres reads of the mail tools (ADR 0062): logged messages, as the member may see them. */
import type { QueryResultRow } from "pg";
import { storeCall } from "../../platform/failures.ts";
import type { AgentCaller } from "../memory/memory.ts";
import type { SqlQuery } from "./mail-db-pg.ts";

/** A thread's logged messages, oldest first; none when the caller isn't a member. */
export const threadMessages = (db: SqlQuery, caller: AgentCaller, threadId: string) =>
  storeCall("mail.threadMessages", async () => {
    const { rows } = await db.query<{ id: string; subject: string }>(
      `SELECT e.id,e.subject FROM email_message e
        JOIN activity a ON a.id=e.activity_id AND a.workspace_id=e.workspace_id
        JOIN member m ON m."organizationId"=e.workspace_id AND m."userId"=$2
        WHERE e.workspace_id=$1 AND a.email_thread_id=$3 ORDER BY e.sent_at,e.id`,
      [caller.workspaceId, caller.userId, threadId],
    );

    return rows;
  });

/** Logged messages that match a search, newest first; none when the caller isn't a member. */
export const searchMessages = (
  db: SqlQuery,
  caller: AgentCaller,
  input: {
    readonly query?: string | undefined;
    readonly recordId?: string | undefined;
    readonly limit?: number | undefined;
  },
) =>
  storeCall("mail.searchMessages", async () => {
    const { rows } = await db.query<QueryResultRow>(
      `SELECT m.id, m.subject, m.from_address AS "from", m.to_addresses AS "to",
                m.cc_addresses AS cc, m.sent_at AS "sentAt", a.email_thread_id AS "threadId"
         FROM email_message m
         LEFT JOIN activity a ON a.id=m.activity_id AND a.workspace_id=m.workspace_id
         WHERE m.workspace_id=$1 AND EXISTS (
           SELECT 1 FROM member WHERE "organizationId"=$1 AND "userId"=$2
         ) AND ($3::text IS NULL OR $3 IN (a.company_id, a.contact_id, a.deal_id))
         AND strpos(lower(concat_ws(' ',m.subject,m.from_address,array_to_string(m.to_addresses,' '),
                                     array_to_string(m.cc_addresses,' '))),lower($4))>0
         ORDER BY m.sent_at DESC,m.id DESC LIMIT $5`,
      [
        caller.workspaceId,
        caller.userId,
        input.recordId ?? null,
        input.query?.trim() ?? "",
        input.limit ?? 25,
      ],
    );

    return rows;
  });
