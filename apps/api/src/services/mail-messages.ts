import { NotFound } from "@crm/core/api";
import { Context, Effect, Layer } from "effect";
import type { Pool } from "pg";
import { MailBodies, type BodyStore } from "./mail-bodies.ts";
import type { AgentCaller } from "./Memory.ts";
import { Postgres } from "./Postgres.ts";

export function mailMessages(db: Pick<Pool, "query">, bodies: Pick<BodyStore, "read">) {
  return async (caller: AgentCaller, id: string) => {
    const {
      rows: [row],
    } = await db.query<{ body_key: string | null; text: string | null; html: string | null }>(
      `SELECT e.body_key,d.text,d.html FROM email_message e
       JOIN member m ON m."organizationId"=e.workspace_id AND m."userId"=$2
       JOIN "user" u ON u.id=m."userId"
       LEFT JOIN workspace_setting s ON s.workspace_id=e.workspace_id
       LEFT JOIN outbound_email d ON d.email_message_id=e.id AND d.workspace_id=e.workspace_id AND d.status='sent'
       WHERE e.workspace_id=$1 AND e.id=$3 AND (
         COALESCE(s.mail_body_visibility,'all')='all' OR (s.mail_body_visibility='participants' AND EXISTS(
           SELECT 1 FROM unnest(ARRAY[e.from_address] || e.to_addresses || e.cc_addresses) addr
           WHERE lower(addr)=lower(u.email) OR EXISTS(
             SELECT 1 FROM mailbox b WHERE b.user_id=u.id AND lower(b.address)=lower(addr))
         )))`,
      [caller.workspaceId, caller.userId, id],
    );

    if (!row) throw new NotFound({ message: "Message unavailable." });

    if (row.body_key) return bodies.read(row.body_key);

    return { text: row.text, html: row.html };
  };
}

export class MailMessages extends Context.Service<MailMessages, ReturnType<typeof mailMessages>>()(
  "@crm/api/MailMessages",
) {
  static readonly layer = Layer.effect(
    MailMessages,
    Effect.gen(function* () {
      return mailMessages(yield* Postgres, yield* MailBodies);
    }),
  ).pipe(Layer.provide([Postgres.layer, MailBodies.layer]));
}
