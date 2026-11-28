/**
 * `createMemoryGmail`: an in-memory mailbox that implements `GmailClient` for tests. It keeps
 * messages, threads, attachments and a history log with ids that only grow, and uses an
 * injected clock. Tests can deliver inbound mail, trim history (so `listHistory` fails with
 * `history_expired`), revoke the token, or queue one failure for a method.
 *
 * Search (`listMessages.q`) knows a small subset of Gmail's syntax: `rfc822msgid:`, `in:`,
 * `label:`, `from:`, `to:`, `after:`, `before:` and `newer_than:<n>d|h`. Anything else fails
 * with `invalid`, so a test never passes on a query Gmail would read differently.
 */
import { Effect } from "effect";
import { base64UrlEncode } from "./encoding.ts";
import {
  GmailError,
  type GmailAttachment,
  type GmailClient,
  type GmailHeader,
  type GmailHistoryList,
  type GmailHistoryRecord,
  type GmailHistoryType,
  type GmailMessage,
  type GmailMessageList,
  type GmailMessagePart,
  type GmailSendAs,
} from "./gmail.ts";
import {
  buildMimeSync,
  headerValue,
  normalizeMessageId,
  type OutgoingMail,
  parseAddressList,
  parseGmailMessage,
  parseMessageIds,
  parseRawMessage,
} from "./mime.ts";

export type GmailMethod = keyof GmailClient;

export interface MemoryGmailOptions {
  readonly address: string;
  readonly displayName?: string;
  /** Epoch milliseconds. */
  readonly now: () => number;
  /** The first history id. Defaults to 1000. */
  readonly startHistoryId?: number;
  readonly sendAs?: ReadonlyArray<GmailSendAs>;
  /**
   * When true, `send` replaces the client's Message-ID with one of Gmail's own, as Gmail is
   * reported to do. Defaults to false. The live behaviour is still to verify.
   */
  readonly replaceMessageId?: boolean;
}

/** Raw RFC 5322 (`raw`), or a message to build with `buildMime` (`mail`). */
export type DeliverInput = (
  | { readonly raw: string; readonly mail?: never }
  | { readonly mail: OutgoingMail; readonly raw?: never }
) & { readonly labelIds?: ReadonlyArray<string> };

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export interface MemoryGmail extends GmailClient {
  readonly address: string;
  /** The current history id. */
  readonly historyId: () => string;
  /** Adds an inbound message (labels INBOX and UNREAD by default) and returns it. */
  readonly deliver: (input: DeliverInput) => GmailMessage;
  /** Every stored message in `full` format, oldest first. */
  readonly messages: () => ReadonlyArray<GmailMessage>;
  /** The raw RFC 5322 text of each `send`, oldest first. */
  readonly sentRaw: () => ReadonlyArray<string>;
  /** Deletes a message and logs `messageDeleted`. */
  readonly remove: (id: string) => void;
  /** Adds and removes labels and logs the change. */
  readonly modifyLabels: (
    id: string,
    add: ReadonlyArray<string>,
    remove: ReadonlyArray<string>,
  ) => void;
  /** Forgets history at or before this id; older start ids then fail with `history_expired`. */
  readonly expireHistoryThrough: (historyId: string) => void;
  /** Every later call fails with `unauthorized`, as after a revoked grant. */
  readonly revokeAccess: () => void;
  /** The next call of `method` fails with `error`. */
  readonly failNext: (method: GmailMethod, error: GmailError) => void;
  /** How many times each method was called. */
  readonly calls: () => Readonly<Partial<Record<GmailMethod, number>>>;
}

interface Stored {
  readonly id: string;
  readonly threadId: string;
  labelIds: string[];
  readonly internalDate: number;
  historyId: string;
  readonly payload: GmailMessagePart;
  readonly raw: string;
  readonly sizeEstimate: number;
}

const PAGE = 100;

function notFound(message: string) {
  return new GmailError({ reason: "not_found", status: 404, message });
}

function invalid(message: string) {
  return new GmailError({ reason: "invalid", status: 400, message });
}

function page<A>(
  items: ReadonlyArray<A>,
  maxResults: number | undefined,
  token: string | undefined,
) {
  const size = Math.max(1, Math.min(maxResults ?? PAGE, 500));
  const start = token ? Number(token) : 0;

  if (!Number.isInteger(start) || start < 0) return null;

  const slice = items.slice(start, start + size);
  const next = start + size < items.length ? String(start + size) : undefined;

  return { slice, next };
}

export function createMemoryGmail(options: MemoryGmailOptions): MemoryGmail {
  const address = options.address.toLowerCase();
  const store = new Map<string, Stored>();
  const order: string[] = [];
  const attachments = new Map<string, { messageId: string; data: string; size: number }>();
  const history: GmailHistoryRecord[] = [];
  const raws: string[] = [];
  const failures = new Map<GmailMethod, GmailError[]>();
  const counts: Partial<Record<GmailMethod, number>> = {};
  let historyCounter = options.startHistoryId ?? 1000;
  let oldestHistory = historyCounter;
  let sequence = 0;
  let revoked = false;

  const nextId = (prefix: string) => {
    sequence += 1;

    return `${prefix}${options.now().toString(16)}${sequence.toString(16).padStart(4, "0")}`;
  };

  const bumpHistory = () => {
    historyCounter += 1;

    return String(historyCounter);
  };

  const guard = <A>(method: GmailMethod, run: () => A | GmailError): Effect.Effect<A, GmailError> =>
    Effect.suspend(() => {
      counts[method] = (counts[method] ?? 0) + 1;

      if (revoked) {
        return Effect.fail(
          new GmailError({ reason: "unauthorized", status: 401, message: "Invalid Credentials" }),
        );
      }

      const queued = failures.get(method)?.shift();

      if (queued) return Effect.fail(queued);

      const result = run();

      return result instanceof GmailError ? Effect.fail(result) : Effect.succeed(result);
    });

  const ref = (stored: Stored) => ({
    id: stored.id,
    threadId: stored.threadId,
    labelIds: [...stored.labelIds],
  });

  /** Moves attachment bodies out of the tree, as Gmail does, and returns the stored tree. */
  const storeAttachments = (messageId: string, part: GmailMessagePart): GmailMessagePart => {
    if (part.parts) {
      return { ...part, parts: part.parts.map((child) => storeAttachments(messageId, child)) };
    }

    if (!part.filename || part.body?.data === undefined) return part;

    const attachmentId = nextId("att_");

    attachments.set(attachmentId, {
      messageId,
      data: part.body.data,
      size: part.body.size ?? 0,
    });

    return { ...part, body: { attachmentId, size: part.body.size ?? 0 } };
  };

  /** Gmail's thread: the thread of a message this one replies to, else a new one. */
  const threadFor = (headers: ReadonlyArray<GmailHeader>): string | null => {
    const parents = new Set([
      ...parseMessageIds(headerValue(headers, "in-reply-to")),
      ...parseMessageIds(headerValue(headers, "references")),
    ]);

    for (const id of order) {
      const stored = store.get(id);

      const messageId = stored
        ? normalizeMessageId(headerValue(stored.payload.headers, "message-id"))
        : null;

      if (stored && messageId && parents.has(messageId)) return stored.threadId;
    }

    return null;
  };

  const insert = (raw: string, labelIds: ReadonlyArray<string>, threadId: string | null) => {
    const id = nextId("msg_");
    let payload = parseRawMessage(raw);
    const headers = [...(payload.headers ?? [])];

    if (!normalizeMessageId(headerValue(headers, "message-id"))) {
      headers.push({ name: "Message-ID", value: `<${id}@mail.gmail.com>` });
    }

    payload = storeAttachments(id, { ...payload, headers });

    const stored: Stored = {
      id,
      threadId: threadId ?? threadFor(headers) ?? id,
      labelIds: [...new Set(labelIds)],
      internalDate: options.now(),
      historyId: bumpHistory(),
      payload,
      raw,
      sizeEstimate: raw.length,
    };

    store.set(id, stored);
    order.push(id);
    history.push({
      id: stored.historyId,
      messages: [{ id, threadId: stored.threadId }],
      messagesAdded: [{ message: ref(stored) }],
    });

    return stored;
  };

  const snippetOf = (stored: Stored) => {
    const parsed = parseGmailMessage({
      id: stored.id,
      threadId: stored.threadId,
      payload: stored.payload,
    });

    const text = parsed.text ?? parsed.html?.replace(/<[^>]*>/g, " ") ?? "";

    return text.replace(/\s+/g, " ").trim().slice(0, 200);
  };

  const full = (stored: Stored): GmailMessage => ({
    id: stored.id,
    threadId: stored.threadId,
    labelIds: [...stored.labelIds],
    snippet: snippetOf(stored),
    historyId: stored.historyId,
    internalDate: String(stored.internalDate),
    sizeEstimate: stored.sizeEstimate,
    payload: stored.payload,
  });

  const matches = (stored: Stored, term: string, now: number): boolean | GmailError => {
    const colon = term.indexOf(":");
    const key = term.slice(0, colon).toLowerCase();
    const value = term.slice(colon + 1).replace(/^"|"$/g, "");
    const headers = stored.payload.headers ?? [];
    const lower = value.toLowerCase();

    switch (key) {
      case "rfc822msgid":
        return normalizeMessageId(headerValue(headers, "message-id")) === normalizeMessageId(value);
      case "in":
      case "label":
        return stored.labelIds.some((label) => label.toLowerCase() === lower);
      case "from":
        return parseAddressList(headerValue(headers, "from")).some((entry) =>
          entry.email.toLowerCase().includes(lower),
        );
      case "to":
        return ["to", "cc", "bcc"].some((name) =>
          parseAddressList(headerValue(headers, name)).some((entry) =>
            entry.email.toLowerCase().includes(lower),
          ),
        );
      case "after":
      case "before": {
        const seconds = Number(value);

        if (!Number.isFinite(seconds)) return invalid(`Bad ${key}: value "${value}".`);

        return key === "after"
          ? stored.internalDate > seconds * 1000
          : stored.internalDate < seconds * 1000;
      }

      case "newer_than": {
        const match = /^(\d+)([dh])$/.exec(value);

        if (!match) return invalid(`Bad newer_than: value "${value}".`);

        const span = Number(match[1]) * (match[2] === "d" ? 86_400_000 : 3_600_000);

        return stored.internalDate >= now - span;
      }

      default:
        return invalid(`The memory Gmail does not know the search term "${term}".`);
    }
  };

  const primarySendAs: Mutable<GmailSendAs> = {
    sendAsEmail: address,
    isPrimary: true,
    isDefault: true,
    verificationStatus: "accepted",
  };

  if (options.displayName) primarySendAs.displayName = options.displayName;

  const client: MemoryGmail = {
    address,

    historyId: () => String(historyCounter),

    deliver: (input) => {
      const raw = input.mail ? buildMimeSync(input.mail, { now: options.now }) : (input.raw ?? "");

      return full(insert(raw, input.labelIds ?? ["INBOX", "UNREAD"], null));
    },

    messages: () =>
      order.flatMap((id) => {
        const stored = store.get(id);

        return stored ? [full(stored)] : [];
      }),

    sentRaw: () => [...raws],

    remove: (id) => {
      const stored = store.get(id);

      if (!stored) return;

      store.delete(id);
      order.splice(order.indexOf(id), 1);
      history.push({
        id: bumpHistory(),
        messages: [{ id, threadId: stored.threadId }],
        messagesDeleted: [{ message: ref(stored) }],
      });
    },

    modifyLabels: (id, add, remove) => {
      const stored = store.get(id);

      if (!stored) return;

      const added = add.filter((label) => !stored.labelIds.includes(label));
      const removed = remove.filter((label) => stored.labelIds.includes(label));

      stored.labelIds = [...stored.labelIds.filter((label) => !removed.includes(label)), ...added];
      stored.historyId = bumpHistory();

      const record: Mutable<GmailHistoryRecord> = {
        id: stored.historyId,
        messages: [{ id, threadId: stored.threadId }],
      };

      if (added.length) record.labelsAdded = [{ message: ref(stored), labelIds: added }];

      if (removed.length) record.labelsRemoved = [{ message: ref(stored), labelIds: removed }];

      history.push(record);
    },

    expireHistoryThrough: (historyId) => {
      oldestHistory = Math.max(oldestHistory, Number(historyId));
    },

    revokeAccess: () => {
      revoked = true;
    },

    failNext: (method, error) => {
      failures.set(method, [...(failures.get(method) ?? []), error]);
    },

    calls: () => ({ ...counts }),

    getProfile: () =>
      guard("getProfile", () => ({
        emailAddress: address,
        messagesTotal: store.size,
        threadsTotal: new Set([...store.values()].map((stored) => stored.threadId)).size,
        historyId: String(historyCounter),
      })),

    send: ({ raw, threadId }) =>
      guard("send", () => {
        const text = raw instanceof Uint8Array ? new TextDecoder().decode(raw) : raw;

        if (threadId && ![...store.values()].some((stored) => stored.threadId === threadId)) {
          return notFound("Requested entity was not found.");
        }

        const head = parseRawMessage(text).headers ?? [];

        const recipients = ["to", "cc", "bcc"].flatMap((name) =>
          parseAddressList(headerValue(head, name)),
        );

        if (recipients.length === 0) return invalid("Recipient address required");

        let message = text;

        if (options.replaceMessageId) {
          const gmailId = `<${nextId("gm_")}@mail.gmail.com>`;

          const replaced = message.replace(
            /^Message-ID:[^\r\n]*(\r?\n[ \t][^\r\n]*)*/im,
            `Message-ID: ${gmailId}`,
          );

          message = replaced === message ? `Message-ID: ${gmailId}\r\n${message}` : replaced;
        }

        raws.push(text);

        const stored = insert(message, ["SENT"], threadId ?? null);

        return { id: stored.id, threadId: stored.threadId, labelIds: [...stored.labelIds] };
      }),

    getMessage: (id, format) =>
      guard("getMessage", () => {
        const stored = store.get(id);

        if (!stored) return notFound("Requested entity was not found.");

        const message = full(stored);

        switch (format.format) {
          case "full":
            return message;
          case "minimal": {
            const { payload: _payload, ...minimal } = message;

            return minimal;
          }

          case "raw": {
            const { payload: _payload, ...rest } = message;

            return { ...rest, raw: base64UrlEncode(stored.raw) };
          }

          case "metadata": {
            const wanted = format.metadataHeaders?.map((name) => name.toLowerCase());

            const headers = (stored.payload.headers ?? []).filter(
              (entry) => !wanted?.length || wanted.includes(entry.name.toLowerCase()),
            );

            return {
              ...message,
              payload: {
                partId: "",
                mimeType: stored.payload.mimeType,
                filename: "",
                headers,
                body: { size: 0 },
              },
            };
          }
        }
      }),

    listMessages: (input = {}) =>
      guard("listMessages", () => {
        const now = options.now();
        const terms = (input.q ?? "").match(/\S+:"[^"]*"|\S+/g) ?? [];
        const selected: Stored[] = [];

        for (const id of order.toReversed()) {
          const stored = store.get(id);

          if (!stored) continue;

          if (
            !input.includeSpamTrash &&
            stored.labelIds.some((label) => label === "SPAM" || label === "TRASH")
          ) {
            continue;
          }

          if (input.labelIds?.some((label) => !stored.labelIds.includes(label))) continue;

          let keep = true;

          for (const term of terms) {
            if (!term.includes(":"))
              return invalid(`The memory Gmail does not know the search term "${term}".`);

            const result = matches(stored, term, now);

            if (result instanceof GmailError) return result;

            keep &&= result;
          }

          if (keep) selected.push(stored);
        }

        const paged = page(selected, input.maxResults, input.pageToken);

        if (!paged) return invalid("Invalid pageToken");

        const list: Mutable<GmailMessageList> = { resultSizeEstimate: selected.length };

        if (paged.slice.length) {
          list.messages = paged.slice.map((stored) => ({
            id: stored.id,
            threadId: stored.threadId,
          }));
        }

        if (paged.next) list.nextPageToken = paged.next;

        return list;
      }),

    listHistory: (input) =>
      guard("listHistory", () => {
        const start = Number(input.startHistoryId);

        if (!Number.isInteger(start)) return invalid("Invalid startHistoryId");

        if (start < oldestHistory) {
          return new GmailError({
            reason: "history_expired",
            status: 404,
            message: "Requested entity was not found.",
          });
        }

        const types = new Set<GmailHistoryType>(input.historyTypes ?? []);

        const keepType = (record: GmailHistoryRecord) =>
          types.size === 0 ||
          (types.has("messageAdded") && Boolean(record.messagesAdded)) ||
          (types.has("messageDeleted") && Boolean(record.messagesDeleted)) ||
          (types.has("labelAdded") && Boolean(record.labelsAdded)) ||
          (types.has("labelRemoved") && Boolean(record.labelsRemoved));

        const keepLabel = (record: GmailHistoryRecord) =>
          !input.labelId ||
          [
            ...(record.messagesAdded ?? []),
            ...(record.messagesDeleted ?? []),
            ...(record.labelsAdded ?? []),
            ...(record.labelsRemoved ?? []),
          ].some((change) => change.message.labelIds?.includes(input.labelId ?? ""));

        const records = history.filter(
          (record) => Number(record.id) > start && keepType(record) && keepLabel(record),
        );

        const paged = page(records, input.maxResults, input.pageToken);

        if (!paged) return invalid("Invalid pageToken");

        const list: Mutable<GmailHistoryList> = { historyId: String(historyCounter) };

        if (paged.slice.length) list.history = paged.slice;

        if (paged.next) list.nextPageToken = paged.next;

        return list;
      }),

    getAttachment: (messageId, attachmentId) =>
      guard("getAttachment", (): GmailAttachment | GmailError => {
        const attachment = attachments.get(attachmentId);

        if (!attachment || attachment.messageId !== messageId || !store.has(messageId)) {
          return notFound("Requested entity was not found.");
        }

        return { attachmentId, size: attachment.size, data: attachment.data };
      }),

    listSendAs: () => guard("listSendAs", () => options.sendAs ?? [primarySendAs]),
  };

  return client;
}
