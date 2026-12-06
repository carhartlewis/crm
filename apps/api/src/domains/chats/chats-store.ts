/**
 * The port for chats' and sidebars' rows (ADR 0062). Every call fails with a `StoreError`;
 * `chats-store-pg.ts` is the Postgres adapter and `chats-store-memory.ts` the in-memory one.
 */
import type { PermissionMode, SidebarLayout } from "@comp/core/chat";
import { Context, Effect, Layer } from "effect";
import { Database } from "../../platform/database.ts";
import type { StoreError } from "../../platform/failures.ts";
import type { Written } from "../../platform/txid.ts";
import { prismaChatsStore } from "./chats-store-pg.ts";

export interface ChatRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly createdById: string | null;
  readonly title: string;
  readonly sessionId: string;
  /** `plan`, `manual`, `auto` or `bypass` (ADR 0019, 0033). */
  readonly permissionMode: string;
  /** The CRM made the title; a person's rename turns it off. Absent means on. */
  readonly autoTitle?: boolean;
  /** The record the chat is about (ADR 0024); absent or null for other chats. */
  readonly recordKind?: string | null;
  readonly recordId?: string | null;
}

/** The chat columns a member may change. */
export interface ChatPatch {
  title?: string;
  permissionMode?: PermissionMode;
  autoTitle?: boolean;
}

type Call<A> = Effect.Effect<A, StoreError>;

/** Row operations inside one transaction. */
export interface ChatTx {
  /** The member's role (`owner`, `admin`, `member`), or null for a non-member. */
  readonly role: (workspaceId: string, userId: string) => Call<string | null>;
  readonly chat: (id: string) => Call<ChatRow | null>;
  readonly insertChat: (row: ChatRow) => Call<void>;
  readonly updateChat: (id: string, patch: ChatPatch) => Call<void>;
  /** Puts every chat the user started in the workspace in `mode`, except chats in Plan. */
  readonly setModeForUser: (
    workspaceId: string,
    userId: string,
    mode: PermissionMode,
  ) => Call<void>;
  readonly deleteChat: (id: string) => Call<void>;
  /** The id of the user's sidebar row in the workspace, if there is one. */
  readonly sidebarId: (workspaceId: string, userId: string) => Call<string | null>;
  readonly saveSidebar: (row: {
    id: string;
    workspaceId: string;
    userId: string;
    layout: SidebarLayout;
    /** False when the client sent no Recents order: the stored one stays. */
    saveRecent: boolean;
  }) => Call<void>;
}

export interface ChatsStoreService {
  /**
   * Runs `f` in one transaction and returns its txid (ADR 0012). A failure of `f` rolls the
   * transaction back and is the result's failure.
   */
  readonly transact: <A, E>(
    f: (tx: ChatTx) => Effect.Effect<A, E>,
  ) => Effect.Effect<Written<A>, E | StoreError>;
  readonly role: (workspaceId: string, userId: string) => Call<string | null>;
  readonly chat: (id: string) => Call<ChatRow | null>;
  readonly chatBySession: (sessionId: string) => Call<ChatRow | null>;
  /** Sets a title the agent made, only while the chat's title is still the CRM's own. */
  readonly setAutoTitle: (id: string, title: string) => Call<boolean>;
  /** Marks a message sent now (Recents order). */
  readonly touch: (id: string) => Call<void>;
}

export class ChatsStore extends Context.Service<ChatsStore, ChatsStoreService>()(
  "@comp/api/chats/ChatsStore",
) {
  /** The Postgres adapter. */
  static readonly layer = Layer.effect(
    ChatsStore,
    Effect.gen(function* () {
      return prismaChatsStore(yield* Database);
    }),
  );
}
