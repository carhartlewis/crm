import type { MailSyncService } from "./mail-sync.ts";
import type { MailSenderService } from "./mail-send.ts";
import type { MailMessagesService } from "./mail-messages.ts";
import { MailDraftInput } from "@comp/core/api";
import { saveDraft } from "./mail-drafts.ts";
import { pgMailDrafts } from "./mail-drafts-pg.ts";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect, Schema } from "effect";
import type { SqlQuery } from "./mail-db-pg.ts";
import { type AgentTool, answer, refuse, tool } from "../comp-tools/agent-tool.ts";
import type { EnrichmentToolCaller } from "../enrichment/enrichment-tools.ts";
import { searchMessages, threadMessages } from "./mail-tools-pg.ts";

/**
 * The mail tools (spec 4.10 lists them no longer, so the gateway does not serve them): search,
 * read, draft, send and sync. A Gmail or mail failure the model cannot act on is a defect.
 */

const SearchInput = Schema.Struct({
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  recordId: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});

export function mailTools(
  db: SqlQuery,
  caller: EnrichmentToolCaller,
  send?: MailSenderService,
  read?: MailMessagesService,
  sync?: MailSyncService,
): AgentTool[] {
  const sendTool = send
    ? (["send_email", "reply_email"] as const).map((name) =>
        tool(
          {
            name,
            description:
              name === "reply_email"
                ? "Send a saved reply draft in its original Google Mail thread. Create it using comp__draft_email with replyToId, then pass its draftId."
                : "Send a saved draft from the member's Google Mail account. Use the draft ID returned by comp__draft_email. A successful retry returns the original delivery.",
            readOnly: false,
            openWorld: true,
            input: Schema.Struct({ draftId: Schema.String }),
          },
          ({ draftId }) =>
            send.send(caller, draftId, name === "reply_email").pipe(
              Effect.catchTags({
                GmailError: Effect.die,
                MailUnavailable: Effect.die,
              }),
              Effect.map((result) =>
                result.ok
                  ? answer({
                      id: result.id,
                      gmailMessageId: result.gmailMessageId,
                      sent: true,
                      sentEmail: caller.origin === "workflow" ? undefined : result.sentEmail,
                    })
                  : refuse(result.message),
              ),
            ),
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
            ({ owner }) =>
              sync.sync(caller, owner).pipe(
                Effect.map(answer),
                // A sync writes idempotently, so Gmail's refusal is a plain failure, not an unknown outcome.
                Effect.catchTags({
                  GmailError: (error) => Effect.succeed(refuse(`Google Mail: ${error.message}`)),
                  MailUnavailable: Effect.die,
                }),
              ),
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
            Effect.fnUntraced(function* ({ threadId }) {
              const rows = yield* threadMessages(db, caller, threadId);

              const bodies = yield* read.many(
                caller,
                rows.map((row) => row.id),
              );

              return answer({
                messages: rows.map((row) => ({
                  id: row.id,
                  subject: row.subject,
                  body: bodies.get(row.id) ?? null,
                })),
              });
            }),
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
      (input) =>
        searchMessages(db, caller, input).pipe(Effect.map((messages) => answer({ messages }))),
    ),
    tool(
      {
        name: "draft_email",
        description:
          "Save an email draft for the signed-in member to review. Pass recipient addresses, subject and plain text. Saving a draft does not send it.",
        readOnly: false,
        input: MailDraftInput,
      },
      (input) => {
        const id = createId(ID_PREFIXES.outbound_email);

        return saveDraft(pgMailDrafts(db), caller, id, input).pipe(
          Effect.as(answer({ id, status: "draft", link: `/?create=email&draft=${id}` })),
          Effect.catchTag("Invalid", (error) => Effect.succeed(refuse(error.message))),
        );
      },
    ),
  ];
}
