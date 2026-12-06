import type { GmailClient, GmailError, GmailMessage } from "@comp/mail/gmail";
import { parseGmailMessage, type ParsedMail } from "@comp/mail/mime";
import { Effect, Result } from "effect";

const headers = ["From", "To", "Cc", "Date", "Message-ID", "In-Reply-To", "References", "Subject"];

/** A message, parsed; null when Gmail no longer has it. */
const read = (request: Effect.Effect<GmailMessage, GmailError>) =>
  request.pipe(
    Effect.map((message): ParsedMail | null => parseGmailMessage(message)),
    Effect.catchIf(
      (error) => error.reason === "not_found",
      () => Effect.succeed(null),
    ),
  );

/** How a matched message is fetched, and what `match` found for it. */
export type Matched<M> = { readonly mode: "full" | "metadata"; readonly match: M } | null;

/** The caller commits the returned cursor only after all of this batch's writes succeed.
 * `match` reads metadata once; its result reaches `store` with the fetched message. */
export const syncHistory = Effect.fnUntraced(function* <M, E>(
  gmail: GmailClient,
  cursor: string | null,
  match: (metadata: ParsedMail) => Effect.Effect<Matched<M>, E>,
  store: (message: ParsedMail, match: M) => Effect.Effect<void, E>,
) {
  const seen = new Set<string>();
  let logged = 0;

  const visit = Effect.fnUntraced(function* (id: string) {
    if (seen.has(id)) return;

    seen.add(id);

    const meta = yield* read(
      gmail.getMessage(id, { format: "metadata", metadataHeaders: headers }),
    );

    if (
      !meta ||
      !meta.from ||
      meta.labelIds.some((label) => ["SPAM", "TRASH", "DRAFT"].includes(label))
    )
      return;
    const matched = yield* match(meta);

    if (!matched) return;

    const message =
      matched.mode === "full" ? yield* read(gmail.getMessage(id, { format: "full" })) : meta;

    if (!message) return;
    yield* store(message, matched.match);
    logged++;
  });

  // Page tokens are sequential. Message writes within each page stay in history order.
  if (cursor) {
    let pageToken: string | undefined;

    do {
      const page = yield* Effect.result(
        gmail.listHistory({ startHistoryId: cursor, historyTypes: ["messageAdded"], pageToken }),
      );

      if (Result.isFailure(page)) {
        if (page.failure.reason === "history_expired") break;

        return yield* page.failure;
      }

      const ids = (page.success.history ?? []).flatMap((row) =>
        (row.messagesAdded ?? []).map((change) => change.message.id),
      );

      // Preserve history order.
      for (const id of ids) yield* visit(id);

      pageToken = page.success.nextPageToken;

      if (!pageToken) return { historyId: page.success.historyId, logged };
    } while (pageToken);
  }

  const profile = yield* gmail.getProfile();
  let pageToken: string | undefined;

  do {
    // List pagination is sequential; finish storing this page before advancing.
    const page = yield* gmail.listMessages({ q: "newer_than:7d", pageToken, maxResults: 100 });

    for (const ref of page.messages ?? []) yield* visit(ref.id);

    pageToken = page.nextPageToken;
  } while (pageToken);

  return { historyId: profile.historyId, logged };
});
