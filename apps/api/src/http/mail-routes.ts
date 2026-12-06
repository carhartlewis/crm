import { NoActiveWorkspace, CompApi, Invalid, NotFound, UpstreamUnavailable } from "@comp/core/api";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { Auth } from "../domains/auth/auth.ts";
import { MailDrafts } from "../domains/mail/mail-drafts.ts";
import { MailMessages } from "../domains/mail/mail-messages.ts";
import { MailSender } from "../domains/mail/mail-send.ts";
import { actor } from "./actor.ts";

const mailCaller = Effect.gen(function* () {
  const { userId, activeWorkspaceId } = yield* actor;

  if (!activeWorkspaceId)
    return yield* Effect.fail(new NoActiveWorkspace({ message: "Select a workspace." }));

  return { userId, workspaceId: activeWorkspaceId };
});

/** A mail call; a store, token or Gmail failure is a 503 the client can retry. */
function mailRequest<A, E>(call: Effect.Effect<A, E>) {
  return call.pipe(
    Effect.mapError((cause) =>
      cause instanceof Invalid || cause instanceof NotFound
        ? cause
        : new UpstreamUnavailable({
            message: "Google Mail is unavailable. Check the draft status before retrying.",
          }),
    ),
  );
}

export const MailHandlers = HttpApiBuilder.group(
  CompApi,
  "mail",
  Effect.fn(function* (handlers) {
    const auth = yield* Auth;
    const readMessage = yield* MailMessages;
    const drafts = yield* MailDrafts;
    const sender = yield* MailSender;

    return handlers
      .handle("setConnection", ({ payload }) =>
        Effect.gen(function* () {
          const { userId } = yield* mailCaller;
          yield* auth.setMailConnection(userId, payload.connect).pipe(
            Effect.mapError(
              () =>
                new UpstreamUnavailable({
                  message: "Could not update your Google Mail connection.",
                }),
            ),
          );

          return { ok: true };
        }),
      )
      .handle("getMessage", ({ params }) =>
        Effect.flatMap(mailCaller, (caller) => mailRequest(readMessage.read(caller, params.id))),
      )
      .handle("replyDraft", ({ params }) =>
        Effect.flatMap(mailCaller, (caller) => mailRequest(drafts.reply(caller, params.id))),
      )
      .handle("saveDraft", ({ params, payload }) =>
        Effect.flatMap(mailCaller, (caller) =>
          mailRequest(drafts.save(caller, params.id, payload)),
        ),
      )
      .handle("getDraft", ({ params }) =>
        Effect.flatMap(mailCaller, (caller) => mailRequest(drafts.get(caller, params.id))),
      )
      .handle("send", ({ params, query }) =>
        Effect.gen(function* () {
          const caller = yield* mailCaller;
          const result = yield* mailRequest(sender.send(caller, params.id, false, query.revision));

          if (!result.ok) return yield* Effect.fail(new Invalid({ message: result.message }));

          return {
            id: result.id,
            gmailMessageId: result.gmailMessageId,
            txid: result.txid,
            logged: result.logged,
          };
        }),
      );
  }),
);
