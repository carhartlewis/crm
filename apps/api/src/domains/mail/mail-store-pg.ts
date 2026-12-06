/** The Postgres adapter of `MailStore` (ADR 0062): one named effect per statement or transaction. */
import { storeCall } from "../../platform/failures.ts";
import type { SqlPool } from "./mail-db-pg.ts";
import { pgMailDrafts } from "./mail-drafts-pg.ts";
import { pgMailSend } from "./mail-send-pg.ts";
import type { BodyRow, MailStoreService } from "./mail-store.ts";
import { pgMailSync } from "./mail-sync-pg.ts";

/** Over a pool, or anything that answers queries and lends a client (tests wrap one). */
export function pgMailStore(pool: SqlPool): MailStoreService {
  return {
    // One visibility query for all ids; messages the caller may not read are absent.
    bodies: (caller, ids) =>
      storeCall("mail.bodies", async () => {
        const { rows } = await pool.query<BodyRow>(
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

        return rows;
      }),
    ...pgMailDrafts(pool),
    ...pgMailSend(pool),
    ...pgMailSync(pool),
  };
}
