import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@comp/core/db";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect } from "effect";
import { Pool } from "pg";
import { dropFixtures, seedWorkspace } from "../compliance/fixtures-pg.ts";
import { prismaChatsStore } from "./chats-store-pg.ts";

/**
 * A chat's kind on local Postgres (ADR 0064): the store raises it in one statement, never lowers
 * it, and leaves the Recents order alone. And its share state (ADR 0066). It runs only when the
 * database has the `kind` and `shared_at` columns; otherwise it skips.
 */

const DATABASE_URL =
  process.env["COMPLIANCE_TEST_DATABASE_URL"] ??
  process.env["HUB_TEST_DATABASE_URL"] ??
  "postgresql://postgres:postgres@localhost:55432/comp_workflows_engine_test";

async function connect() {
  const pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1000 });

  try {
    const columns = await pool.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'chat'
         AND column_name IN ('kind', 'shared_at')`,
    );

    if (columns.rowCount !== 2) throw new Error("no chat kind or shared_at column");

    return pool;
  } catch {
    await pool.end().catch(() => undefined);

    return null;
  }
}

const infra = await connect();

describe.skipIf(!infra)("chat kinds on Postgres", () => {
  // SAFETY: the suite is skipped when `infra` is null.
  const pool = infra as Pool;
  const store = prismaChatsStore(createDb(pool));
  const run = crypto.randomUUID().slice(0, 8);
  const workspaceId = `ws_chat_kind_${run}`;

  const owner = {
    userId: `user_chat_kind_${run}`,
    role: "owner" as const,
    name: "Olive Owner",
    email: `olive-chat-kind-${run}@fixture.example`,
  };

  const newChat = async () => {
    const id = createId(ID_PREFIXES.chat);

    await Effect.runPromise(
      store.transact((tx) =>
        tx.insertChat({
          id,
          workspaceId,
          createdById: owner.userId,
          title: "Hi",
          sessionId: `ses_${id}`,
          permissionMode: "manual",
        }),
      ),
    );

    return id;
  };

  const rowOf = async (id: string) =>
    (
      await pool.query<{ kind: string; last_message_at: Date }>(
        "SELECT kind, last_message_at FROM chat WHERE id = $1",
        [id],
      )
    ).rows[0];

  beforeAll(async () => {
    await seedWorkspace(pool, workspaceId, [owner]);
  });

  afterAll(async () => {
    await dropFixtures(pool, {
      workspaceIds: [workspaceId],
      releaseId: "none",
      userIds: [owner.userId],
    });
    await pool.end();
  });

  test("a new chat is a plain chat, and a raise moves it up only", async () => {
    const id = await newChat();
    const before = await rowOf(id);

    expect(before?.kind).toBe("chat");

    expect(await Effect.runPromise(store.raiseKind(id, "research"))).toBe(true);
    expect(await Effect.runPromise(store.raiseKind(id, "browser"))).toBe(true);
    expect(await Effect.runPromise(store.raiseKind(id, "preview"))).toBe(false);
    expect(await Effect.runPromise(store.raiseKind(id, "browser"))).toBe(false);

    const after = await rowOf(id);

    expect(after?.kind).toBe("browser");
    // The Recents order is the last message's time: a raise leaves it.
    expect(after?.last_message_at).toEqual(before?.last_message_at);
  });

  test("raises at the same time end at the highest kind", async () => {
    const id = await newChat();

    await Promise.all(
      (["evidence", "research", "preview", "browser"] as const).map((kind) =>
        Effect.runPromise(store.raiseKind(id, kind)),
      ),
    );

    expect((await rowOf(id))?.kind).toBe("evidence");
  });

  test("the database refuses a kind outside the five", async () => {
    const id = await newChat();

    await expect(
      pool.query("UPDATE chat SET kind = 'vendor' WHERE id = $1", [id]),
    ).rejects.toThrow();
  });

  test("sharing stamps shared_at, unsharing clears it, and the store reads it back", async () => {
    const id = await newChat();
    const sharedAt = new Date("2026-12-07T09:30:00.000Z");

    expect((await Effect.runPromise(store.chat(id)))?.sharedAt).toBeNull();

    await Effect.runPromise(store.transact((tx) => tx.updateChat(id, { sharedAt })));

    expect((await Effect.runPromise(store.chat(id)))?.sharedAt).toEqual(sharedAt);

    await Effect.runPromise(store.transact((tx) => tx.updateChat(id, { sharedAt: null })));

    expect((await Effect.runPromise(store.chat(id)))?.sharedAt).toBeNull();
  });

  test("names the starter for a shared chat's readers", async () => {
    expect(await Effect.runPromise(store.userName(owner.userId))).toBe("Olive Owner");
    expect(await Effect.runPromise(store.userName(`user_gone_${run}`))).toBeNull();
  });
});
