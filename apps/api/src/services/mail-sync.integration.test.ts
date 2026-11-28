import { expect, test } from "bun:test";
import { GMAIL_READONLY_SCOPE } from "@crm/core/email";
import { createId, ID_PREFIXES } from "@crm/core/ids";
import { createMemoryGmail } from "@crm/mail/testing";
import { Pool } from "pg";
import { makeMailSync } from "./mail-sync.ts";
import { mailMessages } from "./mail-messages.ts";
import type { MailBody } from "./mail-bodies.ts";

const url = process.env["MAIL_TEST_DATABASE_URL"];

test.skipIf(!url)(
  "mailbox workflow logs only matching conversations, checkpoints and enforces body visibility",
  async () => {
    const pool = new Pool({ connectionString: url });
    const workspaceId = createId(ID_PREFIXES.email_message);
    const userId = `user_${workspaceId}`;
    const caller = { workspaceId, userId };
    const address = `${userId}@example.test`;
    const gmail = createMemoryGmail({ address, now: Date.now });
    const data = new Map<string, MailBody>();

    const bodies = {
      async put(key: string, body: MailBody) {
        data.set(key, body);
      },
      async read(key: string) {
        const body = data.get(key);

        if (!body) throw Error("missing");

        return body;
      },
    };

    try {
      await pool.query(
        `INSERT INTO workspace(id,name,slug,website,"createdAt") VALUES($1,'Sync test',$1,'https://example.test',now())`,
        [workspaceId],
      );
      await pool.query(
        `INSERT INTO "user"(id,name,email,"emailVerified","createdAt","updatedAt") VALUES($1,'Owner',$2,true,now(),now())`,
        [userId, address],
      );
      await pool.query(
        `INSERT INTO member(id,"organizationId","userId",role,"createdAt") VALUES($1,$1,$2,'member',now())`,
        [workspaceId, userId],
      );
      await pool.query(
        `INSERT INTO account(id,"userId","accountId","providerId","createdAt","updatedAt") VALUES($1,$2,$1,'google',now(),now())`,
        [workspaceId, userId],
      );
      await pool.query(
        `INSERT INTO mailbox(id,account_id,user_id,google_sub,address,granted_scopes) VALUES($1,$1,$2,$1,$3,$4)`,
        [workspaceId, userId, address, [GMAIL_READONLY_SCOPE]],
      );
      await pool.query(
        `INSERT INTO contact(id,workspace_id,first_name,email) VALUES($1,$1,'Ada','contact@example.org')`,
        [workspaceId],
      );
      gmail.deliver({
        raw: `From: contact@example.org\r\nTo: ${address}\r\nMessage-ID: <known@example.org>\r\nSubject: Proposal\r\n\r\nprivate body`,
      });
      gmail.deliver({
        raw: `From: stranger@example.org\r\nTo: ${address}\r\nSubject: Other\r\n\r\nunrelated body`,
      });
      const sync = makeMailSync(pool, bodies, async () => gmail);
      expect(await sync(caller)).toEqual({ logged: 1 });
      expect(await sync(caller)).toEqual({ logged: 0 });
      expect(data.size).toBe(1);

      const {
        rows: [message],
      } = await pool.query("SELECT id FROM email_message WHERE workspace_id=$1", [workspaceId]);

      const read = mailMessages(pool, bodies);
      expect(await read(caller, message.id)).toMatchObject({ text: "private body" });
      await pool.query(
        "INSERT INTO workspace_setting(workspace_id,mail_body_visibility) VALUES($1,'redacted') ON CONFLICT(workspace_id) DO UPDATE SET mail_body_visibility='redacted'",
        [workspaceId],
      );
      await expect(read(caller, message.id)).rejects.toThrow();
      gmail.deliver({
        raw: `From: other@example.org\r\nTo: ${address}\r\nIn-Reply-To: <known@example.org>\r\nSubject: Re: Proposal\r\n\r\nprivate reply`,
      });
      expect(await sync(caller)).toEqual({ logged: 1 });
      expect(data.size).toBe(1);

      const activities = await pool.query("SELECT subject FROM activity WHERE workspace_id=$1", [
        workspaceId,
      ]);

      expect(activities.rowCount).toBe(1);
      gmail.revokeAccess();
      await expect(sync(caller)).rejects.toThrow();

      const {
        rows: [box],
      } = await pool.query("SELECT status FROM mailbox WHERE id=$1", [workspaceId]);

      expect(box.status).toBe("needs_reconnect");
    } finally {
      await pool.query("DELETE FROM workspace WHERE id=$1", [workspaceId]);
      await pool.query('DELETE FROM "user" WHERE id=$1', [userId]);
      await pool.end();
    }
  },
);
