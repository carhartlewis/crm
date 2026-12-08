import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";
import { ChatErrors } from "./chat-errors.ts";
import { TxId } from "./record-endpoints.ts";
import { Authentication } from "./authentication.ts";

/** Chats with the agent (ADR 0018). Rules in `@comp/core/chat`. */
export const CreateChat = Schema.Struct({
  /** Made in the browser: `createId("cht")`. */
  id: Schema.String,
  title: Schema.String,
  /** `manual` (the default), `auto` or `bypass` (ADR 0019). */
  permissionMode: Schema.optional(Schema.String),
  /**
   * The record the chat is about, from a record sheet's Agent tab (ADR 0024): `company`,
   * `contact` or `deal`, and its id. The agent reads it before each turn.
   */
  recordKind: Schema.optional(Schema.NullOr(Schema.String)),
  recordId: Schema.optional(Schema.NullOr(Schema.String)),
});

export const UpdateChat = Schema.Struct({
  title: Schema.optional(Schema.String),
  permissionMode: Schema.optional(Schema.String),
});

/** Shares a chat by link with the members of its workspace, or makes it private (ADR 0066). */
export const ShareChat = Schema.Struct({ shared: Schema.Boolean });

/**
 * One chat as its starter or a reader of it sees it (ADR 0066). A reader's chat is not in their
 * chats shape, so the chat page reads this. `readOnly` is true for anyone but the starter.
 */
export const ChatSummary = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** What the chat did (ADR 0064). */
  kind: Schema.String,
  recordKind: Schema.NullOr(Schema.String),
  recordId: Schema.NullOr(Schema.String),
  createdById: Schema.NullOr(Schema.String),
  /** The starter's name, for "Shared by"; null when the user is gone. */
  starterName: Schema.NullOr(Schema.String),
  /** When the starter shared it by link (ISO 8601), or null while it is private. */
  sharedAt: Schema.NullOr(Schema.String),
  readOnly: Schema.Boolean,
});

export type ChatSummary = typeof ChatSummary.Type;

/** The eve session a new chat talks to, through `/api/chats/:id/agent`. */
export const ChatCreated = Schema.Struct({ txid: Schema.Number, sessionId: Schema.String });

/**
 * A chat's saved events and the stream cursor after them, for `useEveAgent`'s `initialEvents`
 * and `initialSession`. Events are eve's stream events, passed through unchanged for the starter;
 * a reader of a shared chat gets them without other tools' input and output, and without prompts
 * (ADR 0066).
 */
export const ChatHistory = Schema.Struct({
  session: Schema.Struct({ sessionId: Schema.String, streamIndex: Schema.Number }),
  events: Schema.Array(Schema.Unknown),
});

export type ChatHistory = typeof ChatHistory.Type;

/** A message sent while the agent works, and the task it's working on (the last request). */
export const FollowUp = Schema.Struct({
  message: Schema.String,
  task: Schema.String,
});

/** `steer` redirects the running turn now; `queue` waits for it to finish. */
export const FollowUpMode = Schema.Struct({ mode: Schema.Literals(["steer", "queue"]) });

/** A file to attach to a chat message: its name (which sets its type) and size in bytes. */
export const ChatFileStart = Schema.Struct({ filename: Schema.String, size: Schema.Number });

/** Straight to storage with a token (Vercel Blob), or through the API (development). */
export const ChatFileUpload = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("direct"),
    pathname: Schema.String,
    token: Schema.String,
    contentType: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("api") }),
]);

/** A file's bytes as base64, for uploads through the API. */
export const ChatFileBytes = Schema.Struct({ filename: Schema.String, data: Schema.String });

/** A file the browser uploaded itself, to check. */
export const ChatFileUploaded = Schema.Struct({ filename: Schema.String, url: Schema.String });

/** A stored chat file. */
export const ChatFile = Schema.Struct({ url: Schema.String, mediaType: Schema.String });

export class ChatsApi extends HttpApiGroup.make("chats")
  .add(
    /** Keeps an eve session ready for the caller's next chat (10 minutes, in Redis). */
    HttpApiEndpoint.post("recommend", "/recommend", {
      payload: Schema.Struct({
        chatId: Schema.NullOr(Schema.String),
        draft: Schema.String.check(Schema.isMaxLength(256)),
        context: Schema.optional(
          Schema.Struct({
            kind: Schema.String.check(Schema.isMaxLength(32)),
            id: Schema.String.check(Schema.isMaxLength(128)),
            name: Schema.String.check(Schema.isMaxLength(256)),
            detail: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
          }),
        ),
      }),
      success: Schema.Array(Schema.String),
      error: ChatErrors,
    }),
    HttpApiEndpoint.post("prewarm", "/prewarm", {
      success: HttpApiSchema.NoContent,
      error: ChatErrors,
    }),
    HttpApiEndpoint.post("create", "/", {
      payload: CreateChat,
      success: ChatCreated,
      error: ChatErrors,
    }),
    HttpApiEndpoint.patch("update", "/:id", {
      params: { id: Schema.String },
      payload: UpdateChat,
      success: TxId,
      error: ChatErrors,
    }),
    HttpApiEndpoint.delete("remove", "/:id", {
      params: { id: Schema.String },
      success: TxId,
      error: ChatErrors,
    }),
    /** The chat for its starter or a reader (ADR 0066); Not found for anyone else. */
    HttpApiEndpoint.get("summary", "/:id", {
      params: { id: Schema.String },
      success: ChatSummary,
      error: ChatErrors,
    }),
    /** Shares the chat by link, or makes it private. Its starter only (ADR 0066). */
    HttpApiEndpoint.put("share", "/:id/share", {
      params: { id: Schema.String },
      payload: ShareChat,
      success: TxId,
      error: ChatErrors,
    }),
    HttpApiEndpoint.get("history", "/:id/history", {
      params: { id: Schema.String },
      success: ChatHistory,
      error: ChatErrors,
    }),
    /** Whether a message sent mid-turn redirects the turn or waits for it (a Jev judgement). */
    HttpApiEndpoint.post("followUp", "/:id/follow-up", {
      params: { id: Schema.String },
      payload: FollowUp,
      success: FollowUpMode,
      error: ChatErrors,
    }),
    /** Starts attaching a file to a message: how the browser should send it. */
    HttpApiEndpoint.post("startFile", "/:id/files", {
      params: { id: Schema.String },
      payload: ChatFileStart,
      success: ChatFileUpload,
      error: ChatErrors,
    }),
    /** Stores a file's bytes sent through the API. */
    HttpApiEndpoint.post("storeFile", "/:id/files/bytes", {
      params: { id: Schema.String },
      payload: ChatFileBytes,
      success: ChatFile,
      error: ChatErrors,
    }),
    /** Checks a file the browser uploaded to storage itself. */
    HttpApiEndpoint.post("confirmFile", "/:id/files/confirm", {
      params: { id: Schema.String },
      payload: ChatFileUploaded,
      success: ChatFile,
      error: ChatErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/chats") {}
