import { createId, ID_PREFIXES } from "@comp/core/ids";
import { GmailError } from "@comp/mail/gmail";
import type { ParsedMail } from "@comp/mail/mime";
import { Clock, Context, Effect, Exit, Layer } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import type { AgentCaller } from "../memory/memory.ts";
import type { MailUnavailable } from "./errors.ts";
import { MailAccess } from "./mail-access-adapter.ts";
import { MailBodies } from "./mail-bodies-adapter.ts";
import { type Matched, syncHistory } from "./mail-history.ts";
import { type MailMatch, MailStore, type SyncMailbox } from "./mail-store.ts";

export { readableScopes } from "./mail-sync-pg.ts";

export interface MailSyncService {
  /**
   * Syncs the caller's readable mailboxes in the workspace and logs conversations with matching
   * contacts. A sync for another member (`expectedUser`) logs nothing.
   */
  readonly sync: (
    caller: AgentCaller,
    expectedUser?: string,
  ) => Effect.Effect<{ logged: number }, GmailError | MailUnavailable | StoreError>;
}

const needsReconnect = (error: GmailError | StoreError) =>
  error instanceof GmailError &&
  (error.reason === "unauthorized" || error.reason === "insufficient_scope");

export class MailSync extends Context.Service<MailSync, MailSyncService>()(
  "@comp/api/mail/MailSync",
) {
  /** Needs `MailStore`, `MailBodies` and `MailAccess`. */
  static readonly layer = Layer.effect(
    MailSync,
    Effect.gen(function* () {
      const store = yield* MailStore;
      const bodies = yield* MailBodies;
      const access = yield* MailAccess;

      /**
       * The body is uploaded before the transaction, so S3 never runs under the workspace lock.
       * An upload the row did not take (no longer matched, redacted meanwhile, or another sync
       * stored the message first) is deleted; its key names an id no row has, so it is
       * unreachable until then.
       */
      const storeMail = Effect.fnUntraced(function* (
        caller: AgentCaller,
        box: string,
        msg: ParsedMail,
        match: MailMatch,
      ) {
        const { from } = msg;

        if (!from) return;

        const id = createId(ID_PREFIXES.email_message);

        const upload =
          !match.has_body &&
          match.visibility !== "redacted" &&
          (msg.text !== null || msg.html !== null)
            ? `mail/${caller.workspaceId}/${id}`
            : null;

        if (upload) yield* bodies.put(upload, { text: msg.text, html: msg.html });

        const sentAt = new Date(msg.internalDate ?? msg.date ?? (yield* Clock.currentTimeMillis));

        const kept = yield* store
          .write(caller, box, {
            message: { ...msg, from },
            sentAt,
            person: match.person_id,
            id,
            upload,
          })
          .pipe(
            // The write's error is the one to report; a body left behind is private and
            // unreferenced.
            Effect.tapError(() => (upload ? Effect.ignore(bodies.delete(upload)) : Effect.void)),
          );

        if (upload && kept !== upload) yield* bodies.delete(upload);
      });

      const syncBox = Effect.fnUntraced(function* (caller: AgentCaller, box: SyncMailbox) {
        const { client } = yield* access.authorize(caller.userId, box.account_id);

        const result = yield* syncHistory(
          client,
          box.history_id,
          (msg) =>
            Effect.map(
              store.match(caller, box.id, msg),
              (match): Matched<MailMatch> =>
                match
                  ? { mode: match.visibility === "redacted" ? "metadata" : "full", match }
                  : null,
            ),
          (msg, match) => storeMail(caller, box.id, msg, match),
        ).pipe(
          Effect.tapError((error) =>
            needsReconnect(error) ? store.syncNeedsReconnect(box.id, box.revision) : Effect.void,
          ),
        );

        yield* store.saveCursor(box.id, caller.workspaceId, result.historyId, box.history_id);

        return result.logged;
      });

      const sync = Effect.fn("MailSync.sync")(function* (
        caller: AgentCaller,
        expectedUser?: string,
      ) {
        if (expectedUser && expectedUser !== caller.userId) return { logged: 0 };

        const boxes = yield* store.mailboxes(caller);

        // Every mailbox finishes (and keeps its cursor) even when another one fails.
        const exits = yield* Effect.forEach(boxes, (box) => Effect.exit(syncBox(caller, box)), {
          concurrency: "unbounded",
        });

        let logged = 0;

        for (const exit of exits) {
          if (Exit.isFailure(exit)) return yield* Effect.failCause(exit.cause);

          logged += exit.value;
        }

        return { logged };
      });

      return MailSync.of({ sync });
    }),
  );
}
