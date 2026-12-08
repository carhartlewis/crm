/** The Postgres adapter of `ChatsStore` (ADR 0062): ORM writes plus the txid in one transaction. */
import { chatKindsBelow } from "@comp/core/chat";
import type { Db } from "@comp/core/db";
import { DateTime, Effect } from "effect";
import { storeCall } from "../../platform/failures.ts";
import { type DbTx, transact } from "../../platform/txid.ts";
import type { ChatsStoreService, ChatTx } from "./chats-store.ts";

/** A store call that writes the current time (the Effect `Clock`'s). */
const timed = <A>(operation: string, call: (now: Date) => PromiseLike<A>) =>
  Effect.flatMap(DateTime.nowAsDate, (now) => storeCall(operation, () => call(now)));

function chatTx(tx: DbTx): ChatTx {
  const chats = tx.orm.public.Chat;
  const sidebars = tx.orm.public.Sidebar;

  return {
    role: (workspaceId, userId) =>
      storeCall(
        "chats.tx.role",
        async () =>
          (await tx.orm.public.Member.where({ organizationId: workspaceId, userId }).first())
            ?.role ?? null,
      ),
    chat: (id) => storeCall("chats.tx.chat", () => chats.where({ id }).first()),
    insertChat: (row) =>
      timed("chats.tx.insertChat", async (now) => {
        await chats.create({ ...row, createdAt: now, updatedAt: now, lastMessageAt: now });
      }),
    // `updatedAt` is always written, so the client's txid shows up in the shape stream.
    updateChat: (id, patch) =>
      timed("chats.tx.updateChat", async (now) => {
        await chats.where({ id }).update({ ...patch, updatedAt: now });
      }),
    setModeForUser: (workspaceId, userId, mode) =>
      storeCall("chats.tx.setModeForUser", async () => {
        await tx.query(
          tx.raw.sql`UPDATE chat SET permission_mode = ${mode}, updated_at = now()
            WHERE workspace_id = ${workspaceId} AND created_by_id = ${userId}
              AND permission_mode NOT IN ('plan', ${mode})
            RETURNING id`
            .returnsRow({ id: "pg/text@1" })
            .build(),
        );
      }),
    deleteChat: (id) =>
      storeCall("chats.tx.deleteChat", async () => {
        await chats.where({ id }).delete();
      }),
    sidebarId: (workspaceId, userId) =>
      storeCall(
        "chats.tx.sidebarId",
        async () => (await sidebars.where({ workspaceId, userId }).first())?.id ?? null,
      ),
    saveSidebar: (row) =>
      timed("chats.tx.saveSidebar", async (now) => {
        const values = {
          pinned: [...row.layout.pinned],
          folders: row.layout.folders.map((folder) => ({
            id: folder.id,
            name: folder.name,
            chatIds: [...folder.chatIds],
          })),
          updatedAt: now,
        };

        // A client that sent no Recents order leaves the stored one as it was.
        const updated = await sidebars
          .where({ id: row.id })
          .update(row.saveRecent ? { ...values, recentOrder: [...row.layout.recent] } : values);

        if (updated === null) {
          await sidebars.create({
            id: row.id,
            workspaceId: row.workspaceId,
            userId: row.userId,
            ...values,
            recentOrder: [...row.layout.recent],
          });
        }
      }),
  };
}

export function prismaChatsStore(db: Db): ChatsStoreService {
  const chats = db.orm.public.Chat;

  return {
    transact: (f) => transact(db, "chats.transact", (tx) => f(chatTx(tx))),
    role: (workspaceId, userId) =>
      storeCall(
        "chats.role",
        async () =>
          (await db.orm.public.Member.where({ organizationId: workspaceId, userId }).first())
            ?.role ?? null,
      ),
    chat: (id) => storeCall("chats.chat", () => chats.where({ id }).first()),
    chatBySession: (sessionId) =>
      storeCall("chats.chatBySession", () => chats.where({ sessionId }).first()),
    userName: (userId) =>
      storeCall(
        "chats.userName",
        async () =>
          (await db.orm.public.User.where({ id: userId }).select("name").first())?.name ?? null,
      ),
    setAutoTitle: (id, title) =>
      timed(
        "chats.setAutoTitle",
        async (now) =>
          (await chats.where({ id, autoTitle: true }).update({
            title,
            // Named once: later turns don't rename it.
            autoTitle: false,
            updatedAt: now,
          })) !== null,
      ),
    touch: (id) =>
      timed("chats.touch", async (now) => {
        await chats.where({ id }).update({ lastMessageAt: now, updatedAt: now });
      }),
    // One statement, so two raises at once can't lower each other's kind.
    raiseKind: (id, kind) =>
      storeCall("chats.raiseKind", async () => {
        const { affectedRows } = await db.execute(
          db.raw.sql`UPDATE chat SET kind = ${kind}, updated_at = now()
            WHERE id = ${id}
              AND kind IN (SELECT json_array_elements_text(${JSON.stringify(chatKindsBelow(kind))}::json))`
            .affectedCount()
            .build(),
        );

        return affectedRows > 0;
      }),
  };
}
