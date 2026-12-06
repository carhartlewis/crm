/** Who may use a chat (ADR 0048), and what the chats service's parts share. */
import type { NoActiveWorkspace, NotFound } from "@comp/core/api";
import { isChatId } from "@comp/core/chat";
import { Effect } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import type { ChatAgentService } from "./chat-agent.ts";
import type { ChatsJevService } from "./chats-jev.ts";
import type { ChatsKv } from "./chats-kv-adapter.ts";
import { canSee, type ChatActor, notFound, noWorkspace } from "./chats-rules.ts";
import type { ChatRow, ChatsStoreService } from "./chats-store.ts";

/** What the `Chats` layer gives each part of the service. */
export interface ChatsDeps {
  readonly store: ChatsStoreService;
  readonly agent: ChatAgentService | null;
  readonly jev: ChatsJevService | null;
  readonly kv: ChatsKv;
  /** The actor's active workspace, when they are a member of it. */
  readonly member: (actor: ChatActor) => Effect.Effect<string, NoActiveWorkspace | StoreError>;
  /** A chat the actor may see in their active workspace. */
  readonly visibleChat: (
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

  const visibleChat = Effect.fnUntraced(function* (actor: ChatActor, id: string) {
    const workspaceId = yield* member(actor);
    const chat = isChatId(id) ? yield* store.chat(id) : null;

    if (!chat || chat.workspaceId !== workspaceId || !canSee(chat, actor.id)) {
      return yield* notFound();
    }

    return chat;
  });

  return { member, visibleChat };
}
