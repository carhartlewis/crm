/** Who may use a chat (ADR 0048) or read it (ADR 0066), and what the chats service's parts share. */
import type { NoActiveWorkspace, NotFound } from "@comp/core/api";
import { isChatId } from "@comp/core/chat";
import { Effect } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import type { ChatAgentService } from "./chat-agent.ts";
import type { ChatsJevService } from "./chats-jev.ts";
import type { ChatsKv } from "./chats-kv-adapter.ts";
import { canRead, canSee, type ChatActor, notFound, noWorkspace } from "./chats-rules.ts";
import type { ChatRow, ChatsStoreService } from "./chats-store.ts";

/** What the `Chats` layer gives each part of the service. */
export interface ChatsDeps {
  readonly store: ChatsStoreService;
  readonly agent: ChatAgentService | null;
  readonly jev: ChatsJevService | null;
  readonly kv: ChatsKv;
  /** The actor's active workspace, when they are a member of it. */
  readonly member: (actor: ChatActor) => Effect.Effect<string, NoActiveWorkspace | StoreError>;
  /** A chat the actor started in their active workspace: everything but reading needs this. */
  readonly visibleChat: (
    actor: ChatActor,
    id: string,
  ) => Effect.Effect<ChatRow, NoActiveWorkspace | NotFound | StoreError>;
  /** A chat the actor may read in their active workspace: their own, or one shared by link. */
  readonly readableChat: (
    actor: ChatActor,
    id: string,
  ) => Effect.Effect<ChatRow, NoActiveWorkspace | NotFound | StoreError>;
}

export function chatAccess(store: ChatsStoreService) {
  const member = Effect.fnUntraced(function* (actor: ChatActor) {
    const workspaceId = actor.activeWorkspaceId;

    if (!workspaceId || (yield* store.role(workspaceId, actor.id)) === null) {
      return yield* noWorkspace();
    }

    return workspaceId;
  });

  /** The chat in the actor's active workspace when `allowed`; Not found otherwise. */
  const chatIn = Effect.fnUntraced(function* (
    actor: ChatActor,
    id: string,
    allowed: (chat: ChatRow, userId: string) => boolean,
  ) {
    const workspaceId = yield* member(actor);
    const chat = isChatId(id) ? yield* store.chat(id) : null;

    if (!chat || chat.workspaceId !== workspaceId || !allowed(chat, actor.id)) {
      return yield* notFound();
    }

    return chat;
  });

  const visibleChat = (actor: ChatActor, id: string) => chatIn(actor, id, canSee);

  /**
   * A reader reads a shared chat only while its starter is still a member of its workspace. A
   * starter who left or was removed (or whose user was deleted) can no longer turn sharing off,
   * so their shared chats stop opening for everyone else (ADR 0066).
   */
  const readableChat = Effect.fnUntraced(function* (actor: ChatActor, id: string) {
    const chat = yield* chatIn(actor, id, canRead);

    if (chat.createdById === actor.id) return chat;

    const starter = chat.createdById;

    if (!starter || (yield* store.role(chat.workspaceId, starter)) === null) {
      return yield* notFound();
    }

    return chat;
  });

  return { member, visibleChat, readableChat };
}
