import { expect, test } from "bun:test";
import { GMAIL_READONLY_SCOPE } from "@comp/core/email";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { GmailClient } from "@comp/mail/gmail";
import { createMemoryGmail } from "@comp/mail/testing";
import { Effect, Layer } from "effect";
import { Pool } from "pg";
import { StoreError } from "../../platform/failures.ts";
import type { AgentCaller } from "../memory/memory.ts";
import { MailAccess } from "./mail-access-adapter.ts";
import { type BodyStore, MailBodies, type MailBody } from "./mail-bodies-adapter.ts";
import type { SqlPool, SqlQuery } from "./mail-db-pg.ts";
import { MailMessages } from "./mail-messages.ts";
import { MailStore } from "./mail-store.ts";
import { pgMailStore } from "./mail-store-pg.ts";
import { MailSync } from "./mail-sync.ts";
import { mailTools } from "./mail-tools.ts";

const url = process.env["MAIL_TEST_DATABASE_URL"];

/** Records every statement sent through the pool or its clients, and lets a test act before one runs. */
function recorded(pool: Pool, log: string[], before?: (text: string) => Promise<void>) {
  const watch = (target: SqlQuery): SqlQuery => ({
    async query(text, values) {
      log.push(text);
      await before?.(text);

      return target.query(text, values);
    },
  });

  return {
    ...watch(pool),
    async connect() {
      const client = await pool.connect();

      return { ...watch(client), release: () => client.release() };
    },
  } satisfies SqlPool;
}

/** The sync and message services from their layers, over `db`, the bodies and one Gmail. */
function services(db: SqlPool, bodies: BodyStore, gmail: GmailClient) {
  const layer = Layer.mergeAll(MailSync.layer, MailMessages.layer).pipe(
    Layer.provide([
      Layer.succeed(MailStore, pgMailStore(db)),
      Layer.succeed(MailBodies, bodies),
      Layer.succeed(MailAccess, {
        authorize: () => Effect.succeed({ client: gmail, limit: 350 }),
        reserve: () => Effect.succeed(true),
        release: () => Effect.void,
      }),
    ]),
  );

  const { sync, messages } = Effect.runSync(
    Effect.gen(function* () {
      return { sync: yield* MailSync, messages: yield* MailMessages };
    }).pipe(Effect.provide(layer)),
  );

  return {
    messages,
    sync: (caller: AgentCaller) => Effect.runPromise(sync.sync(caller)),
    read: (caller: AgentCaller, id: string) => Effect.runPromise(messages.read(caller, id)),
  };
}

async function fixture(pool: Pool) {
  const workspaceId = createId(ID_PREFIXES.email_message);
  const userId = `user_${workspaceId}`;
  const caller = { workspaceId, userId };
  const address = `${userId}@example.test`;
  const gmail = createMemoryGmail({ address, now: Date.now });
  const data = new Map<string, MailBody>();
  const uploaded = new Map<string, string | null>();
  const log: string[] = [];

  const bodies: BodyStore = {
    put: (key, body) =>
      Effect.sync(() => {
        log.push(`put ${key}`);
        data.set(key, body);
        uploaded.set(key, body.text);
      }),
    read: (key) =>
      Effect.suspend(() => {
        const body = data.get(key);

        return body
          ? Effect.succeed(body)
          : Effect.fail(new StoreError({ operation: "read", cause: "missing" }));
      }),
    delete: (key) =>
      Effect.sync(() => {
        log.push(`delete ${key}`);
        data.delete(key);
      }),
  };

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

  return {
    workspaceId,
    caller,
    address,
    gmail,
    data,
    uploaded,
    log,
    bodies,
    async cleanup() {
      await pool.query("DELETE FROM workspace WHERE id=$1", [workspaceId]);
      await pool.query('DELETE FROM "user" WHERE id=$1', [userId]);
    },
  };
}

const count = (log: string[], start: string) =>
  log.filter((text) => text.trimStart().startsWith(start)).length;

test.skipIf(!url)(
  "mailbox workflow logs only matching conversations, checkpoints and enforces body visibility",
  async () => {
    const pool = new Pool({ connectionString: url });
    const { workspaceId, caller, address, gmail, data, log, bodies, cleanup } = await fixture(pool);

    try {
      gmail.deliver({
        raw: `From: contact@example.org\r\nTo: ${address}\r\nMessage-ID: <known@example.org>\r\nSubject: Proposal\r\n\r\nprivate body`,
      });
      gmail.deliver({
        raw: `From: stranger@example.org\r\nTo: ${address}\r\nSubject: Other\r\n\r\nunrelated body`,
      });
      const { sync } = services(recorded(pool, log), bodies, gmail);
      expect(await sync(caller)).toEqual({ logged: 1 });

      // Each visited message runs the full match once; only the stored one re-checks under the lock.
      expect(count(log, "WITH eligible")).toBe(2);
      expect(count(log, "WITH parent")).toBe(1);
      expect(log.some((text) => text.includes("SET body_key"))).toBe(false);

      const put = log.findIndex((text) => text.startsWith("put "));
      expect(put).toBeGreaterThanOrEqual(0);
      expect(put).toBeLessThan(log.indexOf("BEGIN"));

      expect(await sync(caller)).toEqual({ logged: 0 });
      expect(data.size).toBe(1);

      const {
        rows: [message],
      } = await pool.query("SELECT id,body_key FROM email_message WHERE workspace_id=$1", [
        workspaceId,
      ]);

      expect(message.body_key).toBe(`mail/${workspaceId}/${message.id}`);
      expect(log[put]).toBe(`put ${message.body_key}`);

      const { read } = services(pool, bodies, gmail);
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
      await cleanup();
      await pool.end();
    }
  },
);

test.skipIf(!url)("a message already stored with a body keeps it and uploads nothing", async () => {
  const pool = new Pool({ connectionString: url });
  const { workspaceId, caller, address, gmail, data, log, bodies, cleanup } = await fixture(pool);
  const existing = createId(ID_PREFIXES.email_message);

  try {
    await pool.query(
      `INSERT INTO email_message(id,workspace_id,message_id,direction,from_address,to_addresses,cc_addresses,subject,sent_at,body_key)
        VALUES($1,$2,'<known@example.org>','inbound','contact@example.org','{}','{}','Proposal',now(),$3)`,
      [existing, workspaceId, `mail/${workspaceId}/${existing}`],
    );
    gmail.deliver({
      raw: `From: contact@example.org\r\nTo: ${address}\r\nMessage-ID: <known@example.org>\r\nSubject: Proposal\r\n\r\nprivate body`,
    });

    expect(await services(pool, bodies, gmail).sync(caller)).toEqual({ logged: 1 });
    expect(log.filter((entry) => /^(put|delete) /.test(entry))).toEqual([]);
    expect(data.size).toBe(0);

    const { rows } = await pool.query(
      `SELECT e.id,e.body_key,loc.email_message_id FROM email_message e
        LEFT JOIN mailbox_message loc ON loc.email_message_id=e.id WHERE e.workspace_id=$1`,
      [workspaceId],
    );

    expect(rows).toEqual([
      { id: existing, body_key: `mail/${workspaceId}/${existing}`, email_message_id: existing },
    ]);
  } finally {
    await cleanup();
    await pool.end();
  }
});

test.skipIf(!url)(
  "an upload is deleted when another sync stores the message first, and a bodiless row takes it",
  async () => {
    const pool = new Pool({ connectionString: url });

    const { workspaceId, caller, address, gmail, data, uploaded, log, bodies, cleanup } =
      await fixture(pool);

    const winner = createId(ID_PREFIXES.email_message);
    const late = createId(ID_PREFIXES.email_message);

    const upload = (text: string) => {
      const key = [...uploaded].find(([, body]) => body?.trim() === text)?.[0];

      if (!key) throw new Error(`Nothing uploaded for ${text}.`);

      return key;
    };

    try {
      gmail.deliver({
        raw: `From: contact@example.org\r\nTo: ${address}\r\nMessage-ID: <known@example.org>\r\nSubject: Proposal\r\n\r\nprivate body`,
      });
      gmail.deliver({
        raw: `From: contact@example.org\r\nTo: ${address}\r\nMessage-ID: <late@example.org>\r\nSubject: Later\r\n\r\nlater body`,
      });

      // Between the upload and the transaction, another sync stores each message: the first with
      // its own body, the second without one (as a send does).
      const { sync } = services(
        recorded(pool, log, async (text) => {
          if (text !== "BEGIN") return;
          const key = log.findLast((entry) => entry.startsWith("put "))?.slice(4) ?? "";
          const known = uploaded.get(key)?.trim() === "private body";
          await pool.query(
            `INSERT INTO email_message(id,workspace_id,message_id,direction,from_address,to_addresses,cc_addresses,subject,sent_at,body_key)
              VALUES($1,$2,$3,'inbound','contact@example.org','{}','{}','Raced',now(),$4)`,
            known
              ? [winner, workspaceId, "<known@example.org>", `mail/${workspaceId}/${winner}`]
              : [late, workspaceId, "<late@example.org>", null],
          );
        }),
        bodies,
        gmail,
      );

      expect(await sync(caller)).toEqual({ logged: 2 });
      expect(uploaded.size).toBe(2);

      const { rows } = await pool.query(
        "SELECT id,message_id,body_key FROM email_message WHERE workspace_id=$1 ORDER BY message_id",
        [workspaceId],
      );

      expect(rows).toEqual([
        {
          id: winner,
          message_id: "<known@example.org>",
          body_key: `mail/${workspaceId}/${winner}`,
        },
        { id: late, message_id: "<late@example.org>", body_key: upload("later body") },
      ]);
      expect(log.filter((entry) => entry.startsWith("delete "))).toEqual([
        `delete ${upload("private body")}`,
      ]);
      expect([...data.keys()]).toEqual([upload("later body")]);
    } finally {
      await cleanup();
      await pool.end();
    }
  },
);

test.skipIf(!url)("a thread read checks visibility for every message at once", async () => {
  const pool = new Pool({ connectionString: url });
  const { caller, address, gmail, log, bodies, cleanup } = await fixture(pool);

  try {
    gmail.deliver({
      raw: `From: contact@example.org\r\nTo: ${address}\r\nMessage-ID: <known@example.org>\r\nSubject: Proposal\r\n\r\nprivate body`,
    });
    const { sync } = services(pool, bodies, gmail);
    expect(await sync(caller)).toEqual({ logged: 1 });
    gmail.deliver({
      raw: `From: other@example.org\r\nTo: ${address}\r\nIn-Reply-To: <known@example.org>\r\nSubject: Re: Proposal\r\n\r\nprivate reply`,
    });
    expect(await sync(caller)).toEqual({ logged: 1 });

    const {
      rows: [thread],
    } = await pool.query("SELECT email_thread_id FROM activity WHERE workspace_id=$1", [
      caller.workspaceId,
    ]);

    const db = recorded(pool, log);

    const tool = mailTools(db, caller, undefined, services(db, bodies, gmail).messages).find(
      (item) => item.tool.name === "comp__get_email_thread",
    );

    log.length = 0;

    const result =
      tool && (await Effect.runPromise(tool.call({ threadId: thread.email_thread_id })));

    expect(log).toHaveLength(2);
    expect(count(log, "SELECT e.id,e.body_key")).toBe(1);
    expect(result?.content).toEqual([
      { type: "text", text: expect.stringContaining("private body") },
    ]);
    expect(result?.content).toEqual([
      { type: "text", text: expect.stringContaining("private reply") },
    ]);
  } finally {
    await cleanup();
    await pool.end();
  }
});
