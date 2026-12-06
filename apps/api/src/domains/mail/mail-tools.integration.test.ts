import { calendarTool } from "../../integrations/google-calendar/google-calendar.ts";
import { setMailConnection } from "./mail-connection-pg.ts";
import { expect, test } from "bun:test";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Pool } from "pg";
import { Effect, Layer } from "effect";
import type { AgentCaller } from "../memory/memory.ts";
import { MailAccess } from "./mail-access-adapter.ts";
import { MailDrafts } from "./mail-drafts.ts";
import { MailSender } from "./mail-send.ts";
import { MailStore } from "./mail-store.ts";
import { pgMailStore } from "./mail-store-pg.ts";
import { createMemoryGmail } from "@comp/mail/testing";
import { GmailError } from "@comp/mail/gmail";
import {
  GOOGLE_CALENDAR_READ_SCOPE,
  GMAIL_SEND_SCOPE,
  GMAIL_READONLY_SCOPE,
} from "@comp/core/email";
import { mailTools } from "./mail-tools.ts";

const url = process.env["MAIL_TEST_DATABASE_URL"];

test.skipIf(!url)(
  "mail tools isolate workspace metadata and draft only for a current member",
  async () => {
    const pool = new Pool({ connectionString: url });
    const client = await pool.connect();
    const nonce = createId(ID_PREFIXES.email_message);
    const workspaceId = `ws_${nonce}`;
    const userId = `user_${nonce}`;

    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO workspace (id,name,slug,website,"createdAt")
      VALUES ($1,'Mail test',$1,'https://example.test',now())`,
        [workspaceId],
      );
      await client.query(
        `INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt")
      VALUES ($1,'Mail test',$2,true,now(),now())`,
        [userId, `${userId}@example.test`],
      );
      await client.query(
        `INSERT INTO member (id,"organizationId","userId",role,"createdAt")
      VALUES ($1,$2,$3,'member',now())`,
        [nonce, workspaceId, userId],
      );
      await client.query(
        `INSERT INTO email_message (id,workspace_id,message_id,direction,from_address,to_addresses,cc_addresses,subject,sent_at)
      VALUES ($1,$2,'<one@example.test>','inbound','person@example.test','{}','{}','Meeting notes',now())`,
        [nonce, workspaceId],
      );

      const tools = mailTools(client, { workspaceId, userId });
      const search = tools.find((item) => item.tool.name === "comp__search_email");
      const draft = tools.find((item) => item.tool.name === "comp__draft_email");

      if (!search || !draft) throw new Error("Missing mail tools");

      expect((await Effect.runPromise(search.call({ query: "meeting" }))).content).toEqual([
        { type: "text", text: expect.stringContaining(nonce) },
      ]);

      const companyId = createId(ID_PREFIXES.company);
      await client.query("INSERT INTO company (id,workspace_id,name) VALUES ($1,$2,'Mail test')", [
        companyId,
        workspaceId,
      ]);

      const message = {
        record: { kind: "company" as const, id: companyId },
        to: ["  Ada@Example.test "],
        subject: "Follow up",
        text: "Thanks.",
      };

      const saved = await Effect.runPromise(draft.call(message));

      expect(saved.isError).toBeFalsy();

      const { rows } = await client.query(
        "SELECT status,to_addresses FROM outbound_email WHERE workspace_id=$1",
        [workspaceId],
      );

      expect(rows).toEqual([{ status: "draft", to_addresses: ["ada@example.test"] }]);

      await client.query(
        `INSERT INTO account (id,"userId","accountId","providerId","createdAt","updatedAt")
        VALUES ($1,$2,$1,'google',now(),now())`,
        [nonce, userId],
      );
      await client.query(
        `INSERT INTO mailbox (id,account_id,user_id,google_sub,address,granted_scopes)
        VALUES ($1,$1,$2,$1,'sender@example.test',$3)`,
        [nonce, userId, [GMAIL_SEND_SCOPE, GMAIL_READONLY_SCOPE]],
      );

      const calendar = calendarTool(
        client,
        { workspaceId, userId },
        () => Effect.succeed({ accessToken: "fixture" }),
        async (endpoint) => {
          expect(endpoint.pathname).toBe("/calendar/v3/calendars/primary/events");
          expect(endpoint.searchParams.get("pageToken")).toBe("next");

          return Response.json({
            items: [
              {
                id: "event-1",
                start: { date: "2026-11-16" },
                end: { date: "2026-11-17" },
                attendees: [{ email: "ada@example.test" }],
              },
            ],
          });
        },
      );

      const range = {
        start: "2026-11-16T00:00:00Z",
        end: "2026-11-23T00:00:00Z",
        pageToken: "next",
      };

      expect((await Effect.runPromise(calendar.call(range))).isError).toBe(true);
      await client.query(
        "UPDATE mailbox SET granted_scopes=array_append(granted_scopes,$2) WHERE id=$1",
        [nonce, GOOGLE_CALENDAR_READ_SCOPE],
      );
      expect((await Effect.runPromise(calendar.call(range))).content).toEqual([
        { type: "text", text: expect.stringContaining("ada@example.test") },
      ]);

      const gmail = createMemoryGmail({
        address: "sender@example.test",
        now: Date.now,
        replaceMessageId: true,
      });

      let available = false;

      // The send and draft services from their layers, over the test's one open transaction.
      const mail = Effect.runSync(
        Effect.gen(function* () {
          return { sender: yield* MailSender, drafts: yield* MailDrafts };
        }).pipe(
          Effect.provide(
            Layer.mergeAll(MailSender.layer, MailDrafts.layer).pipe(
              Layer.provide([
                Layer.succeed(
                  MailStore,
                  pgMailStore({
                    query: (text, values) => client.query(text, values),
                    connect: () => Promise.reject(new Error("Sends and drafts take no client.")),
                  }),
                ),
                Layer.succeed(MailAccess, {
                  authorize: () => Effect.succeed({ client: gmail, limit: 350 }),
                  reserve: () => Effect.sync(() => available),
                  release: () => Effect.void,
                }),
              ]),
            ),
          ),
        ),
      );

      const send = (caller: AgentCaller, id: string, reply?: boolean, revision?: string) =>
        Effect.runPromise(mail.sender.send(caller, id, reply, revision));

      const caller = { userId, workspaceId };

      const {
        rows: [outbound],
      } = await client.query("SELECT id FROM outbound_email WHERE workspace_id=$1", [workspaceId]);

      expect((await send(caller, outbound.id)).ok).toBe(false);
      expect(gmail.sentRaw()).toHaveLength(0);
      available = true;
      const delivered = await send(caller, outbound.id);
      expect(delivered.ok).toBe(true);
      expect(await send(caller, outbound.id)).toMatchObject({ ok: true, id: outbound.id });
      expect(gmail.sentRaw()).toHaveLength(1);

      const { rows: activities } = await client.query(
        "SELECT type,body,company_id FROM activity WHERE workspace_id=$1",
        [workspaceId],
      );

      expect(activities).toEqual([{ type: "email", body: null, company_id: companyId }]);
      expect(gmail.sentRaw()[0]).toContain("Thanks.");

      await Effect.runPromise(draft.call({ ...message, subject: "Uncertain delivery" }));

      const {
        rows: [second],
      } = await client.query(
        "SELECT id FROM outbound_email WHERE workspace_id=$1 AND status='draft'",
        [workspaceId],
      );

      gmail.failNext(
        "send",
        new GmailError({ reason: "upstream", message: "connection lost", status: 0 }),
      );
      expect((await send(caller, second.id)).ok).toBe(false);
      expect((await send(caller, second.id)).ok).toBe(false);
      expect(gmail.calls().send).toBe(2);

      const {
        rows: [uncertain],
      } = await client.query("SELECT status FROM outbound_email WHERE id=$1", [second.id]);

      expect(uncertain.status).toBe("unknown");

      const {
        rows: [logged],
      } = await client.query("SELECT id FROM activity WHERE workspace_id=$1", [workspaceId]);

      const drafts = {
        reply: (who: AgentCaller, id: string) => Effect.runPromise(mail.drafts.reply(who, id)),
        get: (who: AgentCaller, id: string) => Effect.runPromise(mail.drafts.get(who, id)),
        save: (...args: Parameters<typeof mail.drafts.save>) =>
          Effect.runPromise(mail.drafts.save(...args)),
      };

      const reply = await drafts.reply(caller, logged.id);
      const replyDraft = await drafts.get(caller, reply.id);
      expect(replyDraft.subject).toBe("Re: Follow up");
      expect(replyDraft.to).toEqual(["ada@example.test"]);

      const savedReply = await drafts.save(caller, reply.id, {
        expectedRevision: replyDraft.revision,
        ...message,
        subject: replyDraft.subject,
        replyToId: replyDraft.replyToId ?? undefined,
        text: "More details.",
      });

      await expect(
        drafts.save(caller, reply.id, { ...message, expectedRevision: replyDraft.revision }),
      ).rejects.toThrow("draft changed");
      expect((await send(caller, reply.id, true, replyDraft.revision)).ok).toBe(false);
      expect((await send(caller, reply.id, true, savedReply.revision)).ok).toBe(true);
      expect(gmail.sentRaw()[1]).toContain("In-Reply-To:");
      expect(gmail.messages()[1]?.threadId).toBe(gmail.messages()[0]?.threadId);

      await client.query(
        "INSERT INTO email_never_log (id,workspace_id,user_id,pattern) VALUES ($1,$2,$3,'*@example.test')",
        [createId(ID_PREFIXES.email_never_log), workspaceId, userId],
      );
      const privateDraft = createId(ID_PREFIXES.outbound_email);
      await drafts.save(caller, privateDraft, {
        ...message,
        record: { kind: "company", id: companyId },
      });
      expect(await send(caller, privateDraft)).toMatchObject({ ok: true, logged: false });
      expect(gmail.sentRaw()).toHaveLength(3);

      const blockedDraft = createId(ID_PREFIXES.outbound_email);
      await drafts.save(caller, blockedDraft, message);
      await client.query('UPDATE account SET "accessToken"=$2,"refreshToken"=$2 WHERE id=$1', [
        nonce,
        "fixture",
      ]);
      await setMailConnection(client, "another-user", false);
      await setMailConnection(client, userId, false);
      await setMailConnection(client, userId, false);
      expect(await send(caller, blockedDraft)).toMatchObject({ ok: false });
      expect(gmail.sentRaw()).toHaveLength(3);

      const { rows: accounts } = await client.query(
        'SELECT b.status,a."accessToken",a."refreshToken" FROM mailbox b JOIN account a ON a.id=b.account_id WHERE b.id=$1',
        [nonce],
      );

      expect(accounts).toEqual([{ status: "disconnected", accessToken: null, refreshToken: null }]);
      await setMailConnection(client, userId, true);
      expect(await send(caller, blockedDraft)).toMatchObject({ ok: false });

      await client.query('DELETE FROM member WHERE "organizationId"=$1', [workspaceId]);
      expect((await Effect.runPromise(search.call({ query: "meeting" }))).content).toEqual([
        { type: "text", text: '{"messages":[]}' },
      ]);
      expect((await Effect.runPromise(draft.call(message))).isError).toBe(true);
    } finally {
      await client.query("ROLLBACK");
      client.release();
      await pool.end();
    }
  },
);
