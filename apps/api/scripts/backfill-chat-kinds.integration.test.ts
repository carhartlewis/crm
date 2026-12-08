import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect, Option } from "effect";
import { Pool } from "pg";
import type { ChatAgentService } from "../src/domains/chats/chat-agent.ts";
import { ChatAgentError } from "../src/domains/chats/errors.ts";
import { dropFixtures, seedWorkspace } from "../src/domains/compliance/fixtures-pg.ts";
import { backfillChatKinds, pgBackfillParts } from "./backfill-chat-kinds.ts";

/**
 * The chat kind backfill (ADR 0064) on local Postgres, with a fake eve: captures make evidence
 * chats in one statement, and sessions raise the rest. It runs only when the database has the
 * `kind` column; otherwise it skips.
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
       WHERE table_schema = 'public' AND table_name = 'chat' AND column_name = 'kind'`,
    );

    if (columns.rowCount === 0) throw new Error("no chat kind column");

    return pool;
  } catch {
    await pool.end().catch(() => undefined);

    return null;
  }
}

const infra = await connect();

const unused = Effect.die("not used by the backfill");

describe.skipIf(!infra)("backfill:chat-kinds on Postgres", () => {
  // SAFETY: the suite is skipped when `infra` is null.
  const pool = infra as Pool;
  const run = crypto.randomUUID().slice(0, 8);
  const workspaceId = `ws_chat_backfill_${run}`;

  const owner = {
    userId: `user_chat_backfill_${run}`,
    role: "owner" as const,
    name: "Olive Owner",
    email: `olive-chat-backfill-${run}@fixture.example`,
  };

  const other = {
    ...owner,
    userId: `user_chat_other_${run}`,
    email: `other-${run}@fixture.example`,
  };

  const ids = {
    captured: createId(ID_PREFIXES.chat),
    browsed: createId(ID_PREFIXES.chat),
    gone: createId(ID_PREFIXES.chat),
    strangers: createId(ID_PREFIXES.chat),
  };

  /** Sessions eve still has, by session id. */
  const sessions = new Map<string, readonly unknown[]>([
    [
      `ses_${ids.browsed}`,
      [
        {
          type: "call.requested",
          data: { callId: "c1", capability: { kind: "tool", name: "browser" } },
        },
        { type: "call.settled", data: { callId: "c1", outcome: "completed" } },
      ],
    ],
  ]);

  const agent: ChatAgentService = {
    createSession: () => unused,
    readEvents: (_caller, sessionId) =>
      Option.match(Option.fromNullishOr(sessions.get(sessionId)), {
        onNone: () => Effect.fail(new ChatAgentError({ operation: "fake", cause: "gone" })),
        onSome: (events) => Effect.succeed({ events, streamIndex: events.length }),
      }),
    endSession: () => unused,
    forward: () => unused,
    socket: () => unused,
  };

  const insertChat = (id: string, userId = owner.userId) =>
    pool.query(
      `INSERT INTO chat (id, workspace_id, created_by_id, title, session_id, created_at, updated_at, last_message_at)
       VALUES ($1, $2, $3, 'Hi', $4, now(), now(), now())`,
      [id, workspaceId, userId, `ses_${id}`],
    );

  /** A capture the browser tool uploaded from a chat's session, as `actor`. */
  const insertCapture = (originId: string, actor: string) =>
    pool.query(
      `INSERT INTO evidence_capture (id, workspace_id, origin_kind, origin_id, actor_user_id, url,
         title, captured_at, received_at, sha256, stamped_sha256, manifest_sha256, file_key,
         stamped_key, manifest)
       VALUES ($1, $2, 'chat', $3, $4, 'https://example.com', 'Example', now(), now(), 'a', 'b',
         'c', 'k', 's', '{}'::jsonb)`,
      [createId(ID_PREFIXES.evidence_capture), workspaceId, originId, actor],
    );

  const kindOf = async (id: string) =>
    (await pool.query<{ kind: string }>("SELECT kind FROM chat WHERE id = $1", [id])).rows[0]?.kind;

  beforeAll(async () => {
    await seedWorkspace(pool, workspaceId, [owner, other]);

    for (const id of [ids.captured, ids.browsed, ids.gone]) {
      // oxlint-disable-next-line no-await-in-loop -- a few fixture rows.
      await insertChat(id);
    }

    await insertChat(ids.strangers, other.userId);
    await insertCapture(`ses_${ids.captured}`, owner.userId);
    // Another person's capture never names a chat they didn't start.
    await insertCapture(`ses_${ids.strangers}`, owner.userId);
  });

  afterAll(async () => {
    await dropFixtures(pool, {
      workspaceIds: [workspaceId],
      releaseId: "none",
      userIds: [owner.userId, other.userId],
    });
    await pool.end();
  });

  test("captures make evidence chats, sessions raise the rest, and lost sessions are counted", async () => {
    const result = await Effect.runPromise(backfillChatKinds(pgBackfillParts(pool, agent)));

    expect(await kindOf(ids.captured)).toBe("evidence");
    expect(await kindOf(ids.browsed)).toBe("browser");
    expect(await kindOf(ids.gone)).toBe("chat");
    expect(await kindOf(ids.strangers)).toBe("chat");
    // Other suites share the database, so counts are at least this run's own chats.
    expect(result.evidence).toBeGreaterThanOrEqual(1);
    expect(result.raised).toBeGreaterThanOrEqual(1);
    expect(result.unread).toBeGreaterThanOrEqual(2);
  });
});
