import { gmailAccess } from "@comp/core/email";
import type { GmailError } from "@comp/mail/gmail";
import {
  buildMimeSync,
  headerValue,
  parseMessageIds,
  replySubject,
  replyThreading,
} from "@comp/mail/mime";
import { Context, Effect, Layer, Result } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import type { AgentCaller } from "../memory/memory.ts";
import type { MailUnavailable } from "./errors.ts";
import { MailAccess } from "./mail-access-adapter.ts";
import { MailStore } from "./mail-store.ts";

export type SendResult =
  | {
      ok: true;
      id: string;
      gmailMessageId: string;
      txid?: number;
      logged?: boolean;
      sentEmail?: { to: string[]; cc: string[]; subject: string; text: string };
    }
  | { ok: false; message: string };

export interface MailSenderService {
  /**
   * Sends a saved draft from the caller's Google Mail account; a retry after a success answers
   * the first delivery. `requireReply` refuses a draft that replies to nothing, and
   * `expectedRevision` one that changed since the member saw it.
   */
  readonly send: (
    caller: AgentCaller,
    id: string,
    requireReply?: boolean,
    expectedRevision?: string,
  ) => Effect.Effect<SendResult, GmailError | MailUnavailable | StoreError>;
}

const refuse = (message: string): SendResult => ({ ok: false, message });

export class MailSender extends Context.Service<MailSender, MailSenderService>()(
  "@comp/api/mail/MailSender",
) {
  /** Needs `MailStore` and `MailAccess`. */
  static readonly layer = Layer.effect(
    MailSender,
    Effect.gen(function* () {
      const store = yield* MailStore;
      const access = yield* MailAccess;

      const send = Effect.fn("MailSender.send")(function* (
        caller: AgentCaller,
        id: string,
        requireReply = false,
        expectedRevision?: string,
      ) {
        const draft = yield* store.outbound(caller, id);

        if (!draft) return refuse("Draft not found.");

        if (requireReply && !draft.in_reply_to_id)
          return refuse("Choose a reply draft with an original message.");

        if (draft.status === "sent" && draft.gmail_message_id) {
          const delivered: SendResult = { ok: true, id, gmailMessageId: draft.gmail_message_id };

          return delivered;
        }

        if (expectedRevision !== undefined && draft.saved_revision !== expectedRevision)
          return refuse("The draft changed. Review it before sending.");

        if (draft.status !== "draft")
          return refuse(
            "This draft has already been attempted. Check its delivery status before sending again.",
          );

        const scopes = gmailAccess(draft.granted_scopes ?? []);

        if (
          !draft.account_id ||
          !(draft.mailbox_status === "active" || draft.mailbox_status === "paused") ||
          (scopes !== "send" && scopes !== "send_and_read")
        )
          return refuse("Connect Google Mail with permission to send messages.");

        if (draft.in_reply_to_id && (!draft.thread_id || !draft.parent_message_id))
          return refuse("The original message is unavailable in your mailbox.");

        const messageId = `<${id}@${draft.sender.split("@")[1]}>`;

        const { client, limit } = yield* access.authorize(caller.userId, draft.account_id);
        let threading = replyThreading({ messageId: draft.parent_message_id, references: [] });

        if (draft.parent_gmail_id && scopes === "send_and_read") {
          const parent = yield* client.getMessage(draft.parent_gmail_id, {
            format: "metadata",
            metadataHeaders: ["Message-ID", "In-Reply-To", "References"],
          });

          const headers = parent.payload?.headers;
          threading = replyThreading({
            messageId: headerValue(headers, "Message-ID") ?? draft.parent_message_id,
            inReplyTo: headerValue(headers, "In-Reply-To"),
            references: parseMessageIds(headerValue(headers, "References")),
          });
        }

        const raw = buildMimeSync({
          messageId,
          from: { email: draft.sender },
          to: draft.to_addresses.map((email) => ({ email })),
          cc: draft.cc_addresses.map((email) => ({ email })),
          subject: draft.parent_subject ? replySubject(draft.parent_subject) : draft.subject,
          text: draft.text ?? undefined,
          html: draft.html ?? undefined,
          ...threading,
        });

        // Claim after token refresh. Only one caller can cross the network boundary for a draft.
        if (!(yield* store.claim(caller, id, draft.mailbox_id, draft.revision)))
          return refuse("The draft or its access changed. Review it before sending.");

        const admitted = yield* access
          .reserve(draft.mailbox_id, id, limit)
          .pipe(Effect.tapError(() => store.resetClaim(id)));

        if (!admitted) {
          yield* store.resetClaim(id);

          return refuse("Your mailbox reached its rolling 24-hour send limit.");
        }

        const sent = yield* Effect.result(
          client.send({ raw, threadId: draft.thread_id ?? undefined }),
        );

        if (Result.isFailure(sent)) {
          const error = sent.failure;
          const unknown = error.reason === "upstream" || error.reason === "malformed";

          const message = unknown
            ? "Delivery is uncertain. Check Google Mail before sending again."
            : "Google Mail declined the send.";

          yield* store.markFailed(id, unknown ? "unknown" : "failed", message);

          if (error.reason === "unauthorized" || error.reason === "insufficient_scope") {
            yield* store.sendNeedsReconnect(draft.mailbox_id, draft.mailbox_revision);
          }

          if (!unknown) yield* access.release(draft.mailbox_id, id);

          return refuse(message);
        }

        const delivered = sent.success;
        const stored = yield* store.recordDelivery(id, delivered, messageId);

        const result: SendResult = {
          ok: true,
          id,
          gmailMessageId: delivered.id,
          ...stored,
          sentEmail:
            stored.logged && stored.keepBody && draft.text
              ? {
                  to: draft.to_addresses,
                  cc: draft.cc_addresses,
                  subject: draft.parent_subject
                    ? replySubject(draft.parent_subject)
                    : draft.subject,
                  text: draft.text,
                }
              : undefined,
        };

        return result;
      });

      return MailSender.of({ send });
    }),
  );
}
