/**
 * A typed Gmail REST client (v1), server-only. Each call decodes Google's answer with `Schema`
 * and fails with one `GmailError` whose `reason` says what the caller should do: refresh or
 * reconnect (`unauthorized`), ask for the scope again (`insufficient_scope`), resync
 * (`history_expired`), or back off (`rate_limited`).
 *
 * The client holds one access token. Make a new client after a refresh. `fetch` is injected;
 * `createMemoryGmail` in `@comp/mail/testing` implements the same `GmailClient` interface.
 */
import { Effect, Option, Schema } from "effect";
import { base64UrlEncode, toBytes } from "./encoding.ts";
import type { FetchLike } from "./google-oauth.ts";

export const GMAIL_API_BASE = "https://gmail.googleapis.com/gmail/v1";

// --- Schemas --------------------------------------------------------------------------------

/** A history id: an unsigned 64-bit decimal. Checked so `compareHistoryId` cannot throw. */
export const GmailHistoryId = Schema.String.check(
  Schema.makeFilter((value: string) => /^\d{1,20}$/.test(value), {
    expected: "a decimal history id",
  }),
);

export const GmailHeader = Schema.Struct({ name: Schema.String, value: Schema.String });

export type GmailHeader = typeof GmailHeader.Type;

export const GmailPartBody = Schema.Struct({
  /** Set when the content must be fetched with `attachments.get`. */
  attachmentId: Schema.optional(Schema.String),
  size: Schema.optional(Schema.Number),
  /** The decoded content as base64url (Gmail already removed the transfer encoding). */
  data: Schema.optional(Schema.String),
});

export type GmailPartBody = typeof GmailPartBody.Type;

export interface GmailMessagePart {
  readonly partId?: string | undefined;
  readonly mimeType?: string | undefined;
  readonly filename?: string | undefined;
  readonly headers?: ReadonlyArray<GmailHeader> | undefined;
  readonly body?: GmailPartBody | undefined;
  readonly parts?: ReadonlyArray<GmailMessagePart> | undefined;
}

export const GmailMessagePart: Schema.Codec<GmailMessagePart> = Schema.Struct({
  partId: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  filename: Schema.optional(Schema.String),
  headers: Schema.optional(Schema.Array(GmailHeader)),
  body: Schema.optional(GmailPartBody),
  parts: Schema.optional(
    Schema.Array(Schema.suspend((): Schema.Codec<GmailMessagePart> => GmailMessagePart)),
  ),
});

export const GmailMessage = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  labelIds: Schema.optional(Schema.Array(Schema.String)),
  snippet: Schema.optional(Schema.String),
  historyId: Schema.optional(GmailHistoryId),
  /** Epoch milliseconds as a decimal string, as Gmail sends it. */
  internalDate: Schema.optional(Schema.String),
  sizeEstimate: Schema.optional(Schema.Number),
  payload: Schema.optional(GmailMessagePart),
  /** Only with `format: "raw"`: the whole RFC 5322 message as base64url. */
  raw: Schema.optional(Schema.String),
});

export type GmailMessage = typeof GmailMessage.Type;

export const GmailMessageRef = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
});

export type GmailMessageRef = typeof GmailMessageRef.Type;

export const GmailProfile = Schema.Struct({
  emailAddress: Schema.String,
  messagesTotal: Schema.optional(Schema.Number),
  threadsTotal: Schema.optional(Schema.Number),
  historyId: GmailHistoryId,
});

export type GmailProfile = typeof GmailProfile.Type;

export const GmailSent = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  labelIds: Schema.optional(Schema.Array(Schema.String)),
});

export type GmailSent = typeof GmailSent.Type;

export const GmailMessageList = Schema.Struct({
  messages: Schema.optional(Schema.Array(GmailMessageRef)),
  nextPageToken: Schema.optional(Schema.String),
  resultSizeEstimate: Schema.optional(Schema.Number),
});

export type GmailMessageList = typeof GmailMessageList.Type;

const HistoryMessage = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  labelIds: Schema.optional(Schema.Array(Schema.String)),
});

const HistoryLabelChange = Schema.Struct({
  message: HistoryMessage,
  labelIds: Schema.optional(Schema.Array(Schema.String)),
});

export const GmailHistoryRecord = Schema.Struct({
  id: GmailHistoryId,
  messages: Schema.optional(Schema.Array(HistoryMessage)),
  messagesAdded: Schema.optional(Schema.Array(Schema.Struct({ message: HistoryMessage }))),
  messagesDeleted: Schema.optional(Schema.Array(Schema.Struct({ message: HistoryMessage }))),
  labelsAdded: Schema.optional(Schema.Array(HistoryLabelChange)),
  labelsRemoved: Schema.optional(Schema.Array(HistoryLabelChange)),
});

export type GmailHistoryRecord = typeof GmailHistoryRecord.Type;

export const GmailHistoryList = Schema.Struct({
  history: Schema.optional(Schema.Array(GmailHistoryRecord)),
  nextPageToken: Schema.optional(Schema.String),
  /** The mailbox's current history id. Store it after the last page commits. */
  historyId: GmailHistoryId,
});

export type GmailHistoryList = typeof GmailHistoryList.Type;

export const GmailAttachment = Schema.Struct({
  attachmentId: Schema.optional(Schema.String),
  size: Schema.Number,
  /** base64url. */
  data: Schema.String,
});

export type GmailAttachment = typeof GmailAttachment.Type;

export const GmailSendAs = Schema.Struct({
  sendAsEmail: Schema.String,
  displayName: Schema.optional(Schema.String),
  replyToAddress: Schema.optional(Schema.String),
  /** HTML. */
  signature: Schema.optional(Schema.String),
  isPrimary: Schema.optional(Schema.Boolean),
  isDefault: Schema.optional(Schema.Boolean),
  treatAsAlias: Schema.optional(Schema.Boolean),
  verificationStatus: Schema.optional(Schema.String),
});

export type GmailSendAs = typeof GmailSendAs.Type;

const SendAsList = Schema.Struct({ sendAs: Schema.optional(Schema.Array(GmailSendAs)) });

const GoogleErrorBody = Schema.Struct({
  error: Schema.Struct({
    code: Schema.optional(Schema.Number),
    message: Schema.optional(Schema.String),
    status: Schema.optional(Schema.String),
    errors: Schema.optional(
      Schema.Array(
        Schema.Struct({
          reason: Schema.optional(Schema.String),
          message: Schema.optional(Schema.String),
        }),
      ),
    ),
    details: Schema.optional(
      Schema.Array(Schema.Struct({ reason: Schema.optional(Schema.String) })),
    ),
  }),
});

// --- Errors ---------------------------------------------------------------------------------

export type GmailFailure =
  /** 401: the access token expired or was revoked. Refresh; on `invalid_grant`, reconnect. */
  | "unauthorized"
  /** 403 for a scope the grant does not have (granular consent can drop `gmail.readonly`). */
  | "insufficient_scope"
  /** Any other 403, such as a disabled Gmail service for the account. */
  | "forbidden"
  | "not_found"
  /** `history.list` 404: the start history id is too old. Resync with `messages.list`. */
  | "history_expired"
  /** 429, or a 403 rate-limit or quota reason. Back off and try again. */
  | "rate_limited"
  /** Any other 4xx: Gmail refused the request, such as a bad MIME message or a 413 too large. */
  | "invalid"
  /** A network failure or a 5xx. Try again later. */
  | "upstream"
  /** The answer was not the documented shape. */
  | "malformed";

export class GmailError extends Schema.TaggedError<GmailError>()("GmailError", {
  reason: Schema.Literals([
    "unauthorized",
    "insufficient_scope",
    "forbidden",
    "not_found",
    "history_expired",
    "rate_limited",
    "invalid",
    "upstream",
    "malformed",
  ]),
  status: Schema.Number,
  message: Schema.String,
  /** Seconds from `Retry-After`, when Gmail sent one. */
  retryAfter: Schema.optional(Schema.Number),
}) {}

/** True for failures that can succeed later without a person doing anything. */
export function isRetryable(error: GmailError): boolean {
  return error.reason === "rate_limited" || error.reason === "upstream";
}

const RATE_LIMIT_REASONS = new Set([
  "rateLimitExceeded",
  "userRateLimitExceeded",
  "dailyLimitExceeded",
  "quotaExceeded",
  "RATE_LIMIT_EXCEEDED",
]);

const SCOPE_REASONS = new Set(["insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"]);

/** Maps one Gmail error response to a `GmailError`. Exported for tests and other callers. */
export function gmailErrorFrom(
  status: number,
  text: string,
  options: { readonly retryAfter?: string | null; readonly history?: boolean } = {},
): GmailError {
  const body = Option.getOrNull(
    Schema.decodeUnknownOption(Schema.fromJsonString(GoogleErrorBody))(text),
  )?.error;

  const reasons = new Set<string>([
    ...(body?.errors ?? []).flatMap((error) => (error.reason ? [error.reason] : [])),
    ...(body?.details ?? []).flatMap((detail) => (detail.reason ? [detail.reason] : [])),
  ]);

  const has = (set: Set<string>) => [...reasons].some((reason) => set.has(reason));
  const retryAfter = options.retryAfter?.trim();
  const retrySeconds = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : Number.NaN;

  const reason: GmailFailure =
    status === 401
      ? "unauthorized"
      : status === 429 || (status === 403 && has(RATE_LIMIT_REASONS))
        ? "rate_limited"
        : status === 403 && has(SCOPE_REASONS)
          ? "insufficient_scope"
          : status === 403
            ? "forbidden"
            : status === 404
              ? options.history
                ? "history_expired"
                : "not_found"
              : status >= 400 && status < 500
                ? "invalid"
                : "upstream";

  const message = body?.message ?? `Gmail answered ${status}.`;

  return Number.isFinite(retrySeconds)
    ? new GmailError({ reason, status, message, retryAfter: retrySeconds })
    : new GmailError({ reason, status, message });
}

// --- Client ---------------------------------------------------------------------------------

export type GmailHistoryType = "messageAdded" | "messageDeleted" | "labelAdded" | "labelRemoved";

export type GetMessageOptions =
  | { readonly format: "metadata"; readonly metadataHeaders?: ReadonlyArray<string> }
  | { readonly format: "full" }
  | { readonly format: "minimal" }
  | { readonly format: "raw" };

export interface ListMessagesInput {
  /** Gmail search syntax, such as `rfc822msgid:<id@host>` or `newer_than:7d`. */
  readonly q?: string;
  readonly labelIds?: ReadonlyArray<string>;
  readonly maxResults?: number;
  readonly pageToken?: string;
  readonly includeSpamTrash?: boolean;
}

export interface ListHistoryInput {
  readonly startHistoryId: string;
  readonly historyTypes?: ReadonlyArray<GmailHistoryType>;
  readonly labelId?: string;
  readonly maxResults?: number;
  readonly pageToken?: string;
}

export interface SendInput {
  /** The RFC 5322 message (from `buildMime`). The client encodes it as base64url. */
  readonly raw: string | Uint8Array;
  /** Keeps a reply in its thread. The message also needs `In-Reply-To`/`References`. */
  readonly threadId?: string;
}

export interface GmailClient {
  readonly getProfile: () => Effect.Effect<GmailProfile, GmailError>;
  /** `messages.send`. Needs `gmail.send`. The answer has only ids and labels. */
  readonly send: (input: SendInput) => Effect.Effect<GmailSent, GmailError>;
  readonly getMessage: (
    id: string,
    options: GetMessageOptions,
  ) => Effect.Effect<GmailMessage, GmailError>;
  readonly listMessages: (input?: ListMessagesInput) => Effect.Effect<GmailMessageList, GmailError>;
  /** `history.list`. Fails with `history_expired` when `startHistoryId` is too old. */
  readonly listHistory: (input: ListHistoryInput) => Effect.Effect<GmailHistoryList, GmailError>;
  readonly getAttachment: (
    messageId: string,
    attachmentId: string,
  ) => Effect.Effect<GmailAttachment, GmailError>;
  /** `settings.sendAs.list`: addresses, display names and signatures. Needs a read scope. */
  readonly listSendAs: () => Effect.Effect<ReadonlyArray<GmailSendAs>, GmailError>;
}

export interface GmailClientConfig {
  readonly accessToken: string;
  readonly fetch?: FetchLike;
  readonly baseUrl?: string;
  /** Defaults to `me`, the mailbox the token belongs to. */
  readonly userId?: string;
}

type Query = Record<string, string | number | boolean | ReadonlyArray<string> | undefined>;

export function createGmailClient(config: GmailClientConfig): GmailClient {
  const fetchImpl = config.fetch ?? fetch;
  const base = `${config.baseUrl ?? GMAIL_API_BASE}/users/${encodeURIComponent(config.userId ?? "me")}`;

  const request = <A>(
    schema: Schema.Codec<A, unknown>,
    path: string,
    options: {
      readonly query?: Query;
      readonly body?: unknown;
      readonly history?: boolean;
    } = {},
  ): Effect.Effect<A, GmailError> =>
    Effect.gen(function* () {
      const url = new URL(`${base}${path}`);

      for (const [key, value] of Object.entries(options.query ?? {})) {
        if (value === undefined) continue;

        if (Array.isArray(value)) {
          for (const item of value) url.searchParams.append(key, String(item));
        } else {
          url.searchParams.set(key, String(value));
        }
      }

      const response = yield* Effect.tryPromise({
        try: async (signal) => {
          const headers = new Headers({
            authorization: `Bearer ${config.accessToken}`,
            accept: "application/json",
          });

          const init: RequestInit = { method: "GET", headers, signal };

          if (options.body !== undefined) {
            headers.set("content-type", "application/json");
            init.method = "POST";
            init.body = JSON.stringify(options.body);
          }

          const answer = await fetchImpl(url, init);

          return {
            ok: answer.ok,
            status: answer.status,
            retryAfter: answer.headers.get("retry-after"),
            text: await answer.text(),
          };
        },
        catch: (cause) =>
          new GmailError({
            reason: "upstream",
            status: 0,
            message: `Gmail did not answer: ${String(cause)}`,
          }),
      });

      if (!response.ok) {
        return yield* gmailErrorFrom(response.status, response.text, {
          retryAfter: response.retryAfter,
          history: options.history ?? false,
        });
      }

      const decoded = Option.getOrNull(
        Schema.decodeUnknownOption(Schema.fromJsonString(schema))(response.text),
      );

      if (decoded === null) {
        return yield* new GmailError({
          reason: "malformed",
          status: response.status,
          message: `Gmail's answer to ${path} did not have the documented shape.`,
        });
      }

      return decoded;
    });

  return {
    getProfile: () => request(GmailProfile, "/profile"),

    send: ({ raw, threadId }) =>
      request(GmailSent, "/messages/send", {
        body: { raw: base64UrlEncode(toBytes(raw)), threadId },
      }),

    getMessage: (id, options) =>
      request(GmailMessage, `/messages/${encodeURIComponent(id)}`, {
        query: {
          format: options.format,
          metadataHeaders: options.format === "metadata" ? options.metadataHeaders : undefined,
        },
      }),

    listMessages: (input = {}) =>
      request(GmailMessageList, "/messages", {
        query: {
          q: input.q,
          labelIds: input.labelIds,
          maxResults: input.maxResults,
          pageToken: input.pageToken,
          includeSpamTrash: input.includeSpamTrash,
        },
      }),

    listHistory: (input) =>
      request(GmailHistoryList, "/history", {
        history: true,
        query: {
          startHistoryId: input.startHistoryId,
          historyTypes: input.historyTypes,
          labelId: input.labelId,
          maxResults: input.maxResults,
          pageToken: input.pageToken,
        },
      }),

    getAttachment: (messageId, attachmentId) =>
      request(
        GmailAttachment,
        `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
      ),

    listSendAs: () =>
      request(SendAsList, "/settings/sendAs").pipe(Effect.map((list) => list.sendAs ?? [])),
  };
}

/**
 * Orders two history ids. They are unsigned 64-bit decimals, so compare them as bigints. Pass
 * only ids decoded with {@link GmailHistoryId}; any other string throws.
 */
export function compareHistoryId(a: string, b: string): -1 | 0 | 1 {
  const left = BigInt(a);
  const right = BigInt(b);

  return left < right ? -1 : left > right ? 1 : 0;
}
