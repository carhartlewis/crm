/**
 * A chat's kind (ADR 0064): the agent reports the tools a turn used, and a capture upload names
 * the chat it was made in. Each raises the stored kind; nothing lowers it. Server-side only: the
 * shape stream carries the change, and no client waits on a txid for it.
 */
import { type ChatKind, chatKindOfTools, DEFAULT_CHAT_KIND } from "@comp/core/chat";
import { Effect } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { canSee, notFound } from "./chats-rules.ts";
import type { ChatRow, ChatsStoreService } from "./chats-store.ts";

/** Who calls: the user and workspace the agent's token names. */
interface Caller {
  readonly userId: string;
  readonly workspaceId: string;
}

/** The chat when it is in the caller's workspace and the caller sees it (ADR 0048). */
const ownChat = (chat: ChatRow | null, caller: Caller) =>
  chat && chat.workspaceId === caller.workspaceId && canSee(chat, caller.userId) ? chat : null;

export function chatsKind({ store }: { readonly store: ChatsStoreService }) {
  /** The same checks as a title from the agent: Not found unless the caller sees the chat. */
  const kindFromAgent = Effect.fn("Chats.kindFromAgent")(function* (
    caller: Caller,
    sessionId: string,
    tools: readonly string[],
  ) {
    const chat = ownChat(yield* store.chatBySession(sessionId), caller);

    if (!chat) return yield* notFound();

    const kind: ChatKind = chatKindOfTools(tools);

    if (kind !== DEFAULT_CHAT_KIND) yield* store.raiseKind(chat.id, kind);
  }, dieOnStoreError);

  /**
   * A capture made in a chat makes it an evidence chat. The browser tool names the chat by its
   * session id; a chat id works too. A capture from another workspace or person changes nothing.
   */
  const kindFromCapture = Effect.fn("Chats.kindFromCapture")(function* (
    caller: Caller,
    originId: string,
  ) {
    const chat = ownChat(
      (yield* store.chatBySession(originId)) ?? (yield* store.chat(originId)),
      caller,
    );

    if (chat) yield* store.raiseKind(chat.id, "evidence");
  }, dieOnStoreError);

  return { kindFromAgent, kindFromCapture };
}
