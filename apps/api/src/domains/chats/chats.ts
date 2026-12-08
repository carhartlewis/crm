import {
  type AgentUnavailable,
  type ChatHistory,
  type ChatSummary,
  type Forbidden,
  Invalid,
  type NoActiveWorkspace,
  type NotFound,
} from "@comp/core/api";
import type { ComposerContext, FolderInput } from "@comp/core/chat";
import type { ChatFileUpload, StoredChatFile } from "@comp/core/storage";
import { Context, Effect, Layer, type Option } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { ChatFiles } from "../../platform/images.ts";
import { Kv } from "../../platform/kv.ts";
import { chatFilesCalls } from "./chat-files-adapter.ts";
import { ChatAgent } from "./chat-agent.ts";
import type { AgentCaller, AgentSocket } from "./chat-caller.ts";
import { chatAccess } from "./chats-access.ts";
import { chatsKind } from "./chats-kind.ts";
import { chatsComposer } from "./chats-composer.ts";
import { ChatsJev } from "./chats-jev.ts";
import { chatsKv } from "./chats-kv-adapter.ts";
import { chatsProxy } from "./chats-proxy.ts";
import type { ChatActor } from "./chats-rules.ts";
import { ChatsStore } from "./chats-store.ts";
import { chatsWrites } from "./chats-writes.ts";
import type { FollowUpMode } from "./follow-up.ts";

export {
  canRead,
  canSee,
  type ChatActor,
  HISTORY_CACHE_MAX_BYTES,
  HISTORY_READ_WAIT_MS,
  HISTORY_TTL_SECONDS,
  isRelayPath,
  isRelaySocketPath,
  PREWARM_CHECK_MS,
  PREWARM_TTL_SECONDS,
  proxiedSession,
  RELAY_SOCKET_LIFETIME_MS,
  relayTicketSocketPath,
} from "./chats-rules.ts";

export type { ChatPatch, ChatRow, ChatTx } from "./chats-store.ts";

export { readerEvents } from "./reader-events.ts";

type TxId = { readonly txid: number };

type Failure = NotFound | NoActiveWorkspace | Invalid | Forbidden | AgentUnavailable;

type Chats$<A> = Effect.Effect<A, Failure>;

export interface ChatsService {
  readonly recommend: (
    actor: ChatActor,
    chatId: string | null,
    draft: string,
    context?: ComposerContext | undefined,
  ) => Chats$<readonly string[]>;
  readonly prewarm: (actor: ChatActor) => Chats$<void>;
  readonly create: (
    actor: ChatActor,
    input: {
      id: string;
      title: string;
      permissionMode?: string | undefined;
      recordKind?: string | null | undefined;
      recordId?: string | null | undefined;
    },
  ) => Chats$<{ txid: number; sessionId: string }>;
  readonly update: (
    actor: ChatActor,
    id: string,
    input: { title?: string | undefined; permissionMode?: string | undefined },
  ) => Chats$<TxId>;
  /**
   * Shares the chat by link with the members of its workspace, or makes it private again
   * (ADR 0066). Its starter only; Not found for anyone else.
   */
  readonly share: (actor: ChatActor, id: string, shared: boolean) => Chats$<TxId>;
  readonly remove: (actor: ChatActor, id: string) => Chats$<TxId>;
  /**
   * The chat's events. Its starter gets them all; a member reading a shared chat gets them
   * without other tools' input and output, and without prompts (ADR 0066).
   */
  readonly history: (actor: ChatActor, id: string) => Chats$<ChatHistory>;
  /** The chat for its starter or, while it is shared, a member of its workspace (ADR 0066). */
  readonly summary: (actor: ChatActor, id: string) => Chats$<ChatSummary>;
  /** Succeeds when the actor started the chat; Not found otherwise. */
  readonly visible: (actor: ChatActor, id: string) => Chats$<void>;
  /**
   * Starts a file upload to the chat. Only someone who can see the chat attaches files to it;
   * Invalid when chats don't take the file's type or size.
   */
  readonly startFile: (
    actor: ChatActor,
    id: string,
    file: { filename: string; size: number },
  ) => Chats$<ChatFileUpload>;
  /** Stores a file's bytes sent through the API (base64), with the same checks as `startFile`. */
  readonly storeFile: (
    actor: ChatActor,
    id: string,
    file: { filename: string; base64: string },
  ) => Chats$<StoredChatFile>;
  /** Checks a file the browser uploaded to storage itself, with the same checks. */
  readonly confirmFile: (
    actor: ChatActor,
    id: string,
    file: { filename: string; url: string },
  ) => Chats$<StoredChatFile>;
  /** Whether a message sent mid-turn redirects the turn or waits for it. */
  readonly followUp: (
    actor: ChatActor,
    id: string,
    input: { message: string; task: string },
  ) => Chats$<{ mode: FollowUpMode }>;
  /**
   * The agent names a chat after its first turn (a small model, in the agent). Kept only while
   * the title is still the CRM's own; the caller must see the chat.
   */
  readonly titleFromAgent: (
    caller: { userId: string; workspaceId: string },
    sessionId: string,
    title: string,
  ) => Chats$<void>;
  /**
   * The agent reports the tools a turn used; a tool that ranks above the chat's kind raises it
   * (ADR 0064). The same checks as `titleFromAgent`.
   */
  readonly kindFromAgent: (
    caller: { userId: string; workspaceId: string },
    sessionId: string,
    tools: readonly string[],
  ) => Chats$<void>;
  /**
   * A capture uploaded from a chat (`origin_id`: its session or chat id) makes it an evidence
   * chat, when the caller sees that chat in the token's workspace. Never fails for a stranger's id.
   */
  readonly kindFromCapture: (
    caller: { userId: string; workspaceId: string },
    originId: string,
  ) => Effect.Effect<void>;
  readonly saveSidebar: (
    actor: ChatActor,
    input: {
      id: string;
      pinned: readonly string[];
      folders: readonly FolderInput[];
      recentOrder?: readonly string[] | undefined;
    },
  ) => Chats$<TxId>;
  /**
   * The agent proxy: forwards `path` (`/eve/v1/session/<id>…`) when the caller may see the chat
   * and the path names the chat's own session. Not found otherwise, so ids leak nothing.
   */
  readonly forward: (
    actor: ChatActor,
    chatId: string,
    path: string,
    request: Request,
  ) => Chats$<Response>;
  /**
   * A single-use ticket for the desktop relay's WebSocket (ADR 0045), after the same checks as a
   * relay request: a visible chat, its own session, its starter. A WebSocket carries no cookie
   * through the dev front or most proxies, so the socket presents the ticket instead.
   */
  readonly relayTicket: (
    actor: ChatActor,
    chatId: string,
    path: string,
  ) => Chats$<{ ticket: string }>;
  /** Takes a ticket for `path` on the chat; the caller it was issued to, or none. */
  readonly redeemRelayTicket: (
    ticket: string,
    chatId: string,
    path: string,
  ) => Effect.Effect<Option.Option<AgentCaller>>;
  /** Opens the relay WebSocket on the agent for a redeemed caller. */
  readonly relaySocket: (caller: AgentCaller, path: string) => Chats$<AgentSocket>;
}

/** A file chats don't take: not a document, sheet, image or text file, or too large. */
const refusedFile = () =>
  Effect.fail(new Invalid({ message: "Attach a document, sheet, image or text file under 30 MB" }));

export class Chats extends Context.Service<Chats, ChatsService>()("@comp/api/chats/Chats") {
  /** Needs `ChatsStore`, `ChatAgent`, `ChatsJev`, `Kv` and `ChatFiles`: their layers in the app. */
  static readonly layer = Layer.effect(
    Chats,
    Effect.gen(function* () {
      const store = yield* ChatsStore;
      const access = chatAccess(store);

      const deps = {
        store,
        agent: yield* ChatAgent,
        jev: yield* ChatsJev,
        kv: chatsKv(yield* Kv),
        ...access,
      };

      const files = chatFilesCalls(yield* ChatFiles);
      const { createSession, ...composer } = chatsComposer(deps);

      const visible = Effect.fn("Chats.visible")(function* (actor: ChatActor, id: string) {
        yield* access.visibleChat(actor, id);
      }, dieOnStoreError);

      const summary = Effect.fn("Chats.summary")(function* (actor: ChatActor, id: string) {
        const chat = yield* access.readableChat(actor, id);
        const starterName = chat.createdById ? yield* store.userName(chat.createdById) : null;

        return {
          id: chat.id,
          title: chat.title,
          kind: chat.kind ?? "chat",
          recordKind: chat.recordKind ?? null,
          recordId: chat.recordId ?? null,
          createdById: chat.createdById,
          starterName,
          sharedAt: chat.sharedAt ? chat.sharedAt.toISOString() : null,
          readOnly: chat.createdById !== actor.id,
        };
      }, dieOnStoreError);

      const startFile = Effect.fn("Chats.startFile")(function* (
        actor: ChatActor,
        id: string,
        file: { filename: string; size: number },
      ) {
        yield* access.visibleChat(actor, id);

        return (yield* files.start(id, file.filename, file.size)) ?? (yield* refusedFile());
      }, dieOnStoreError);

      const storeFile = Effect.fn("Chats.storeFile")(function* (
        actor: ChatActor,
        id: string,
        file: { filename: string; base64: string },
      ) {
        yield* access.visibleChat(actor, id);

        const bytes = Uint8Array.fromBase64(file.base64);

        return (yield* files.store(id, file.filename, bytes)) ?? (yield* refusedFile());
      }, dieOnStoreError);

      const confirmFile = Effect.fn("Chats.confirmFile")(function* (
        actor: ChatActor,
        id: string,
        file: { filename: string; url: string },
      ) {
        yield* access.visibleChat(actor, id);

        return (yield* files.confirm(id, file.filename, file.url)) ?? (yield* refusedFile());
      }, dieOnStoreError);

      return Chats.of({
        ...composer,
        ...chatsWrites(deps, createSession),
        ...chatsProxy(deps),
        ...chatsKind(deps),
        visible,
        summary,
        startFile,
        storeFile,
        confirmFile,
      });
    }),
  );
}
