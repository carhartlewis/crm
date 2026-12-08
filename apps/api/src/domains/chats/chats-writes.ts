/**
 * The chats service's writes: chats and the sidebar, each in one transaction with the
 * membership check, returning its txid for the client (ADR 0012).
 */
import {
  type AgentUnavailable,
  Invalid,
  type NoActiveWorkspace,
  type NotFound,
} from "@comp/core/api";
import {
  DEFAULT_PERMISSION_MODE,
  type FolderInput,
  isChatId,
  isPermissionMode,
  isSidebarId,
  normalizeChatTitle,
  parseSidebarLayout,
} from "@comp/core/chat";
import { isChatRecordKind, isRecordOfKind } from "@comp/core/records";
import { DateTime, Effect } from "effect";
import { dieOnStoreError, type StoreError } from "../../platform/failures.ts";
import type { ChatsDeps } from "./chats-access.ts";
import {
  badMode,
  canSee,
  type ChatActor,
  historyKey,
  notFound,
  noWorkspace,
} from "./chats-rules.ts";
import type { ChatPatch, ChatTx } from "./chats-store.ts";

type Failure = NotFound | NoActiveWorkspace | Invalid | AgentUnavailable;

/** A write inside the membership check's transaction. */
type Apply<A> = (workspaceId: string, tx: ChatTx) => Effect.Effect<A, Failure | StoreError>;

export function chatsWrites(
  { store, agent, kv }: ChatsDeps,
  createSession: (
    actor: ChatActor,
    workspaceId: string,
  ) => Effect.Effect<string, AgentUnavailable | StoreError>,
) {
  /** Membership, the write and the txid in one transaction. */
  const write = <A>(actor: ChatActor, apply: Apply<A>) => {
    const workspaceId = actor.activeWorkspaceId;

    if (!workspaceId) return Effect.fail(noWorkspace());

    return store.transact((tx) =>
      Effect.flatMap(tx.role(workspaceId, actor.id), (role) =>
        role === null ? Effect.fail(noWorkspace()) : apply(workspaceId, tx),
      ),
    );
  };

  /** The chat, when the actor may change it. */
  const ownChat = Effect.fnUntraced(function* (
    actor: ChatActor,
    workspaceId: string,
    tx: ChatTx,
    id: string,
  ) {
    const chat = isChatId(id) ? yield* tx.chat(id) : null;

    if (!chat || chat.workspaceId !== workspaceId || !canSee(chat, actor.id)) {
      return yield* notFound();
    }

    return chat;
  });

  const create = Effect.fn("Chats.create")(function* (
    actor: ChatActor,
    input: {
      id: string;
      title: string;
      permissionMode?: string | undefined;
      recordKind?: string | null | undefined;
      recordId?: string | null | undefined;
    },
  ) {
    if (!isChatId(input.id)) return yield* new Invalid({ message: "That chat id is not valid" });

    const permissionMode = input.permissionMode ?? DEFAULT_PERMISSION_MODE;

    if (!isPermissionMode(permissionMode)) return yield* badMode();

    const title = normalizeChatTitle(input.title);

    if (!title.ok) return yield* new Invalid({ message: title.message });

    const recordKind = input.recordKind ?? null;
    const recordId = input.recordId ?? null;

    if (
      (recordKind === null) !== (recordId === null) ||
      (recordKind !== null &&
        recordId !== null &&
        (!isChatRecordKind(recordKind) || !isRecordOfKind(recordKind, recordId)))
    ) {
      return yield* new Invalid({ message: "That record is not valid" });
    }

    const workspaceId = actor.activeWorkspaceId;

    if (!workspaceId) return yield* noWorkspace();

    const sessionId = yield* createSession(actor, workspaceId);

    const { txid } = yield* write(actor, (_, tx) =>
      Effect.gen(function* () {
        if (yield* tx.chat(input.id)) {
          return yield* new Invalid({ message: "A chat with this id already exists" });
        }

        // A new chat's mode is the person's mode too (ADR 0033), as on New chat's mode menu.
        if (permissionMode !== "plan") {
          yield* tx.setModeForUser(workspaceId, actor.id, permissionMode);
        }

        yield* tx.insertChat({
          id: input.id,
          workspaceId,
          createdById: actor.id,
          title: title.value,
          sessionId,
          permissionMode,
          recordKind,
          recordId,
        });
      }),
    );

    return { txid, sessionId };
  }, dieOnStoreError);

  const update = Effect.fn("Chats.update")(function* (
    actor: ChatActor,
    id: string,
    input: { title?: string | undefined; permissionMode?: string | undefined },
  ) {
    const title = input.title === undefined ? undefined : normalizeChatTitle(input.title);

    if (title && !title.ok) return yield* new Invalid({ message: title.message });

    const mode = input.permissionMode;

    if (mode !== undefined && !isPermissionMode(mode)) return yield* badMode();

    const { txid } = yield* write(actor, (workspaceId, tx) =>
      Effect.gen(function* () {
        yield* ownChat(actor, workspaceId, tx, id);

        const patch: ChatPatch = {};

        // A person's title is theirs: the agent stops naming the chat.
        if (title?.ok) {
          patch.title = title.value;
          patch.autoTitle = false;
        }

        if (mode !== undefined) patch.permissionMode = mode;

        // A mode is the person's, so it changes all their chats (ADR 0033). Plan is for one
        // task: it changes only this chat, and chats in Plan keep it until their plan runs.
        if (mode !== undefined && mode !== "plan") {
          yield* tx.setModeForUser(workspaceId, actor.id, mode);
        }

        yield* tx.updateChat(id, patch);
      }),
    );

    return { txid };
  }, dieOnStoreError);

  /**
   * Shares the chat by link with the members of its workspace, or makes it private again
   * (ADR 0066). Only its starter does; anyone else gets Not found.
   */
  const share = Effect.fn("Chats.share")(function* (actor: ChatActor, id: string, shared: boolean) {
    const sharedAt = shared ? yield* DateTime.nowAsDate : null;

    const { txid } = yield* write(actor, (workspaceId, tx) =>
      Effect.gen(function* () {
        yield* ownChat(actor, workspaceId, tx, id);
        yield* tx.updateChat(id, { sharedAt });
      }),
    );

    return { txid };
  }, dieOnStoreError);

  const remove = Effect.fn("Chats.remove")(function* (actor: ChatActor, id: string) {
    const { result: sessionId, txid } = yield* write(actor, (workspaceId, tx) =>
      Effect.gen(function* () {
        const chat = yield* ownChat(actor, workspaceId, tx, id);

        yield* tx.deleteChat(id);

        return chat.sessionId;
      }),
    );

    yield* kv.delete(historyKey(id));

    if (agent) yield* agent.endSession(sessionId).pipe(Effect.ignore);

    return { txid };
  }, dieOnStoreError);

  const titleFromAgent = Effect.fn("Chats.titleFromAgent")(function* (
    caller: { userId: string; workspaceId: string },
    sessionId: string,
    title: string,
  ) {
    const name = normalizeChatTitle(title);

    if (!name.ok) return yield* new Invalid({ message: name.message });

    const chat = yield* store.chatBySession(sessionId);

    if (!chat || chat.workspaceId !== caller.workspaceId || !canSee(chat, caller.userId)) {
      return yield* notFound();
    }

    yield* store.setAutoTitle(chat.id, name.value);
  }, dieOnStoreError);

  const saveSidebar = Effect.fn("Chats.saveSidebar")(function* (
    actor: ChatActor,
    input: {
      id: string;
      pinned: readonly string[];
      folders: readonly FolderInput[];
      recentOrder?: readonly string[] | undefined;
    },
  ) {
    const layout = parseSidebarLayout(input.pinned, input.folders, input.recentOrder);

    const { txid } = yield* write(actor, (workspaceId, tx) =>
      Effect.gen(function* () {
        // The first save names the row; later saves keep the stored id whatever the client sends.
        const id = (yield* tx.sidebarId(workspaceId, actor.id)) ?? input.id;

        if (!isSidebarId(id))
          return yield* new Invalid({ message: "That sidebar id is not valid" });

        yield* tx.saveSidebar({
          id,
          workspaceId,
          userId: actor.id,
          layout,
          saveRecent: input.recentOrder !== undefined,
        });
      }),
    );

    return { txid };
  }, dieOnStoreError);

  return { create, update, share, remove, titleFromAgent, saveSidebar };
}
