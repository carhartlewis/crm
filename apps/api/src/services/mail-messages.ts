import { NotFound } from "@comp/core/api";
import { Context, Effect, Layer } from "effect";
import { MailBodies, type BodyStore, type MailBody } from "./mail-bodies.ts";
import type { SqlQuery } from "./mail-db.ts";
import type { AgentCaller } from "./Memory.ts";
import { Postgres } from "./Postgres.ts";

/** Bodies of the messages the caller may read, keyed by message id. One visibility query for
 * all ids; messages the caller may not read are absent. */
function readBodies(db: SqlQuery, bodies: Pick<BodyStore, "read">) {
  return async (caller: AgentCaller, ids: readonly string[]) => {
    if (ids.length === 0) return new Map<string, MailBody>();

    const { rows } = await db.query<{
      id: string;
      body_key: string | null;
      text: string | null;
      html: string | null;
    }>(
      `SELECT e.id,e.body_key,d.text,d.html FROM email_message e
       JOIN member m ON m."organizationId"=e.workspace_id AND m."userId"=$2
       JOIN "user" u ON u.id=m."userId"
       LEFT JOIN workspace_setting s ON s.workspace_id=e.workspace_id
       LEFT JOIN outbound_email d ON d.email_message_id=e.id AND d.workspace_id=e.workspace_id AND d.status='sent'
       WHERE e.workspace_id=$1 AND e.id=ANY($3::text[]) AND (
         COALESCE(s.mail_body_visibility,'all')='all' OR (s.mail_body_visibility='participants' AND EXISTS(
           SELECT 1 FROM unnest(ARRAY[e.from_address] || e.to_addresses || e.cc_addresses) addr
           WHERE lower(addr)=lower(u.email) OR EXISTS(
             SELECT 1 FROM mailbox b WHERE b.user_id=u.id AND lower(b.address)=lower(addr))
         )))`,
      [caller.workspaceId, caller.userId, ids],
    );

    return new Map(
      await Promise.all(
        rows.map(
          async (row) =>
            [
              row.id,
              row.body_key ? await bodies.read(row.body_key) : { text: row.text, html: row.html },
            ] as const,
        ),
      ),
    );
  };
}

export function mailMessages(db: SqlQuery, bodies: Pick<BodyStore, "read">) {
  const many = readBodies(db, bodies);

  return Object.assign(
    async (caller: AgentCaller, id: string) => {
      const body = (await many(caller, [id])).get(id);

      if (!body) throw new NotFound({ message: "Message unavailable." });

      return body;
    },
    { many },
  );
}

export class MailMessages extends Context.Service<MailMessages, ReturnType<typeof mailMessages>>()(
  "@comp/api/MailMessages",
) {
  static readonly layer = Layer.effect(
    MailMessages,
    Effect.gen(function* () {
      return mailMessages(yield* Postgres, yield* MailBodies);
    }),
  ).pipe(Layer.provide([Postgres.layer, MailBodies.layer]));
}
