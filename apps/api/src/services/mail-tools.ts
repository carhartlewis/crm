import type { makeMailSync } from "./mail-sync.ts";
import type { makeMailSender } from "./mail-send.ts";
import type { mailMessages } from "./mail-messages.ts";
import { NotFound, Invalid, MailDraftInput } from "@crm/core/api";
import { mailDrafts } from "./mail-drafts.ts";
import { createId, ID_PREFIXES } from "@crm/core/ids";
import { GmailError } from "@crm/mail/gmail";
import { Schema } from "effect";
import type { Pool } from "pg";
import { answer, refuse, tool } from "./crm-tools.ts";
import type { EnrichmentToolCaller } from "./enrichment-tools.ts";

const SearchInput = Schema.Struct({
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  recordId: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});

export function mailTools(
  db: Pick<Pool, "query">,
  caller: EnrichmentToolCaller,
  send?: ReturnType<typeof makeMailSender>,
  read?: ReturnType<typeof mailMessages>,
  sync?: ReturnType<typeof makeMailSync>,
) {
  const sendTool = send
    ? (["send_email", "reply_email"] as const).map((name) =>
        tool(
          {
            name,
            description:
              name === "reply_email"
                ? "Send a saved reply draft in its original Google Mail thread. Create it using crm__draft_email with replyToId, then pass its draftId."
                : "Send a saved draft from the member's Google Mail account. Use the draft ID returned by crm__draft_email. A successful retry returns the original delivery.",
            readOnly: false,
            openWorld: true,
            input: Schema.Struct({ draftId: Schema.String }),
          },
          async ({ draftId }) => {
            const result = await send(caller, draftId, name === "reply_email");

            return result.ok
              ? answer({
                  id: result.id,
                  gmailMessageId: result.gmailMessageId,
                  sent: true,
                  sentEmail: caller.origin === "workflow" ? undefined : result.sentEmail,
                })
              : refuse(result.message);
          },
        ),
      )
    : [];

  return [
    ...(sync
      ? [
          tool(
            {
              name: "sync_google_mail",
              description:
                "Sync the current member's mailbox and log conversations with matching contacts.",
              readOnly: false,
              input: Schema.Struct({ owner: Schema.optional(Schema.String) }),
            },
            async ({ owner }) => {
              try {
                return answer(await sync(caller, owner));
              } catch (error) {
                // A sync writes idempotently, so Gmail's refusal is a plain failure, not an unknown outcome.
                if (error instanceof GmailError) return refuse(`Google Mail: ${error.message}`);
                throw error;
              }
            },
          ),
        ]
      : []),
    ...(read
      ? [
          tool(
            {
              name: "get_email_thread",
              description:
                "Read logged Google Mail messages in a workspace thread, with each body subject to the member's visibility.",
              readOnly: true,
              input: Schema.Struct({ threadId: Schema.String }),
            },
            async ({ threadId }) => {
              const { rows } = await db.query<{ id: string; subject: string }>(
                `SELECT e.id,e.subject FROM email_message e
        JOIN activity a ON a.id=e.activity_id AND a.workspace_id=e.workspace_id
        JOIN member m ON m."organizationId"=e.workspace_id AND m."userId"=$2
        WHERE e.workspace_id=$1 AND a.email_thread_id=$3 ORDER BY e.sent_at,e.id`,
                [caller.workspaceId, caller.userId, threadId],
              );

              const messages = await Promise.all(
                rows.map(async (row) => {
                  try {
                    return { id: row.id, subject: row.subject, body: await read(caller, row.id) };
                  } catch (error) {
                    if (error instanceof NotFound)
                      return { id: row.id, subject: row.subject, body: null };
                    throw error;
                  }
                }),
              );

              return answer({ messages });
            },
          ),
        ]
      : []),
    ...sendTool,
    tool(
      {
        name: "search_email",
        description:
          "Find logged email by subject, participant address or CRM record ID in this workspace. Returns message metadata, newest first.",
        readOnly: true,
        input: SearchInput,
      },
      async ({ query, recordId, limit }) => {
        const { rows } = await db.query(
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
          [caller.workspaceId, caller.userId, recordId ?? null, query?.trim() ?? "", limit ?? 25],
        );

        return answer({ messages: rows });
      },
    ),
    tool(
      {
        name: "draft_email",
        description:
          "Save an email draft for the signed-in member to review. Pass recipient addresses, subject and plain text. Saving a draft does not send it.",
        readOnly: false,
        input: MailDraftInput,
      },
      async (input) => {
        const id = createId(ID_PREFIXES.outbound_email);

        try {
          await mailDrafts(db).save(caller, id, input);

          return answer({ id, status: "draft", link: `/?create=email&draft=${id}` });
        } catch (error) {
          if (error instanceof Invalid) return refuse(error.message);
          throw error;
        }
      },
    ),
  ];
}
