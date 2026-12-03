import type { GmailClient, GmailError, GmailMessage } from "@comp/mail/gmail";
import { parseGmailMessage, type ParsedMail } from "@comp/mail/mime";
import { Effect, Result } from "effect";

const headers = ["From", "To", "Cc", "Date", "Message-ID", "In-Reply-To", "References", "Subject"];

async function run<A>(request: Effect.Effect<A, GmailError>) {
  const result = await Effect.runPromise(Effect.result(request));

  if (Result.isFailure(result)) throw result.failure;

  return result.success;
}

async function read(request: Effect.Effect<GmailMessage, GmailError>) {
  const result = await Effect.runPromise(Effect.result(request));

  if (Result.isSuccess(result)) return parseGmailMessage(result.success);

  if (result.failure.reason === "not_found") return null;

  throw result.failure;
}

/** The caller commits the returned cursor only after all of this batch's writes succeed.
 * `match` reads metadata once; its result reaches `store` with the fetched message. */
export async function syncHistory<M>(
  gmail: GmailClient,
  cursor: string | null,
  match: (metadata: ParsedMail) => Promise<{ mode: "full" | "metadata"; match: M } | null>,
  store: (message: ParsedMail, match: M) => Promise<void>,
) {
  const seen = new Set<string>();
  let logged = 0;

  async function visit(id: string) {
    if (seen.has(id)) return;
    seen.add(id);
    const meta = await read(gmail.getMessage(id, { format: "metadata", metadataHeaders: headers }));

    if (
      !meta ||
      !meta.from ||
      meta.labelIds.some((label) => ["SPAM", "TRASH", "DRAFT"].includes(label))
    )
      return;
    const matched = await match(meta);

    if (!matched) return;

    const message =
      matched.mode === "full" ? await read(gmail.getMessage(id, { format: "full" })) : meta;

    if (!message) return;
    await store(message, matched.match);
    logged++;
  }

  // Page tokens are sequential. Message writes within each page stay in history order.
  if (cursor) {
    let pageToken: string | undefined;

    do {
      // oxlint-disable-next-line no-await-in-loop -- each page supplies the following token.
      const page = await Effect.runPromise(
        Effect.result(
          gmail.listHistory({ startHistoryId: cursor, historyTypes: ["messageAdded"], pageToken }),
        ),
      );

      if (Result.isFailure(page)) {
        if (page.failure.reason === "history_expired") break;
        throw page.failure;
      }

      const ids = (page.success.history ?? []).flatMap((row) =>
        (row.messagesAdded ?? []).map((change) => change.message.id),
      );

      for (const id of ids) {
        // oxlint-disable-next-line no-await-in-loop -- preserve history order.
        await visit(id);
      }

      pageToken = page.success.nextPageToken;

      if (!pageToken) return { historyId: page.success.historyId, logged };
    } while (pageToken);
  }

  const profile = await run(gmail.getProfile());
  let pageToken: string | undefined;

  do {
    // oxlint-disable-next-line no-await-in-loop -- list pagination is sequential.
    const page = await run(gmail.listMessages({ q: "newer_than:7d", pageToken, maxResults: 100 }));

    for (const ref of page.messages ?? []) {
      // oxlint-disable-next-line no-await-in-loop -- finish storing this page before advancing.
      await visit(ref.id);
    }

    pageToken = page.nextPageToken;
  } while (pageToken);

  return { historyId: profile.historyId, logged };
}
