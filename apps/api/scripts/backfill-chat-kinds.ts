import { type ChatKind, chatKindOfTools, chatKindsBelow, DEFAULT_CHAT_KIND } from "@comp/core/chat";
import { createDb } from "@comp/core/db";
import { Duration, Effect, Option } from "effect";
import { Pool } from "pg";
import { eveChatAgent } from "../src/domains/chats/chat-agent-adapter.ts";
import type { ChatAgentService } from "../src/domains/chats/chat-agent.ts";
import { toolNamesInEvents } from "../src/domains/chats/chat-kind-events.ts";
import { prismaChatsStore } from "../src/domains/chats/chats-store-pg.ts";
import { isLocalUrl } from "./rename-redis.ts";

/**
 * `bun run backfill:chat-kinds` (ADR 0064): gives chats made before chats had a kind the kind
 * they earned. Run it once after the `chat_kind` migration. First, one statement makes every chat
 * with a capture an evidence chat. Then it reads each chat still below `browser` from its eve
 * session, a few at a time, and raises its kind from the tools it ran. Raises only, so a second
 * run, or a chat the agent raised meanwhile, changes nothing. A session eve no longer has is
 * counted and skipped.
 */

/** How many sessions it reads at once, and how long it waits for one. */
const READ_CONCURRENCY = 4;
const READ_TIMEOUT = Duration.seconds(30);

/** A chat to read: its session, and the person who started it (the session's caller). */
export interface BackfillChat {
  readonly id: string;
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly name: string;
  readonly email: string;
}

/** What the backfill reads and writes. */
export interface BackfillParts {
  /** Makes every chat with a capture an evidence chat; the number of chats raised. */
  readonly raiseCaptured: Effect.Effect<number, unknown>;
  /** The chats whose tools could still raise them: kinds below `browser`. */
  readonly chats: Effect.Effect<readonly BackfillChat[], unknown>;
  /** The session's events from the start; none when eve can't give them. */
  readonly readEvents: (chat: BackfillChat) => Effect.Effect<Option.Option<readonly unknown[]>>;
  readonly raiseKind: (id: string, kind: ChatKind) => Effect.Effect<boolean, unknown>;
}

export interface BackfillResult {
  /** Chats raised to evidence by their captures. */
  readonly evidence: number;
  /** Chats whose sessions were read. */
  readonly read: number;
  /** Chats raised from their tools. */
  readonly raised: number;
  /** Chats whose sessions eve no longer has, or didn't answer for. */
  readonly unread: number;
}

type Outcome = "raised" | "kept" | "unread";

export const backfillChatKinds = Effect.fn("backfillChatKinds")(function* (parts: BackfillParts) {
  const evidence = yield* parts.raiseCaptured;
  const chats = yield* parts.chats;

  const outcomes = yield* Effect.forEach(
    chats,
    (chat) =>
      Effect.flatMap(parts.readEvents(chat), (events): Effect.Effect<Outcome, unknown> => {
        if (Option.isNone(events)) return Effect.succeed("unread");

        const kind = chatKindOfTools(toolNamesInEvents(events.value));

        if (kind === DEFAULT_CHAT_KIND) return Effect.succeed("kept");

        return Effect.map(parts.raiseKind(chat.id, kind), (raised) => (raised ? "raised" : "kept"));
      }),
    { concurrency: READ_CONCURRENCY },
  );

  const count = (outcome: Outcome) => outcomes.filter((item) => item === outcome).length;

  return {
    evidence,
    read: outcomes.length - count("unread"),
    raised: count("raised"),
    unread: count("unread"),
  } satisfies BackfillResult;
});

/**
 * One statement: a chat with a capture made in it, by the person who started it, is an evidence
 * chat. The browser tool names the chat by its session id; a chat id counts too.
 */
export const RAISE_CAPTURED_SQL = `UPDATE chat c SET kind = 'evidence', updated_at = now()
  WHERE c.kind <> 'evidence' AND EXISTS (
    SELECT 1 FROM evidence_capture e
    WHERE e.origin_kind = 'chat' AND e.workspace_id = c.workspace_id
      AND e.actor_user_id = c.created_by_id AND e.origin_id IN (c.id, c.session_id))`;

const CHATS_SQL = `SELECT c.id, c.session_id, c.workspace_id, u.id AS user_id, u.name, u.email
  FROM chat c JOIN "user" u ON u.id = c.created_by_id
  WHERE c.kind = ANY($1::text[]) ORDER BY c.created_at`;

interface ChatRow {
  readonly id: string;
  readonly session_id: string;
  readonly workspace_id: string;
  readonly user_id: string;
  readonly name: string;
  readonly email: string;
}

const query = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => cause });

/** The backfill's parts over Postgres and the eve agent. */
export function pgBackfillParts(pool: Pool, agent: ChatAgentService): BackfillParts {
  const store = prismaChatsStore(createDb(pool));

  return {
    raiseCaptured: query(async () => (await pool.query(RAISE_CAPTURED_SQL)).rowCount ?? 0),
    chats: query(async () =>
      (await pool.query<ChatRow>(CHATS_SQL, [chatKindsBelow("browser")])).rows.map((row) => ({
        id: row.id,
        sessionId: row.session_id,
        workspaceId: row.workspace_id,
        userId: row.user_id,
        name: row.name,
        email: row.email,
      })),
    ),
    readEvents: (chat) =>
      agent
        .readEvents(
          { id: chat.userId, name: chat.name, email: chat.email, workspaceId: chat.workspaceId },
          chat.sessionId,
          0,
        )
        .pipe(
          Effect.map(({ events }) => events),
          Effect.option,
          Effect.timeoutOption(READ_TIMEOUT),
          Effect.map(Option.flatten),
        ),
    raiseKind: store.raiseKind,
  };
}

if (import.meta.main) {
  const databaseUrl = process.env["DATABASE_URL"];
  const secret = process.env["AGENT_PROXY_SECRET"];
  const agentUrl = process.env["AGENT_URL"] ?? "http://localhost:2000";

  if (!databaseUrl || !secret) {
    console.error(
      "backfill:chat-kinds: DATABASE_URL and AGENT_PROXY_SECRET are required (see apps/api/.env.example).",
    );
    process.exit(1);
  }

  if (!isLocalUrl(databaseUrl) && process.env["ALLOW_REMOTE_MIGRATE"] !== "1") {
    console.error(
      `backfill:chat-kinds: refusing non-local database host "${new URL(databaseUrl).hostname}". Set ALLOW_REMOTE_MIGRATE=1 to override.`,
    );
    process.exit(1);
  }

  const pool = new Pool({ connectionString: databaseUrl });

  try {
    const result = await Effect.runPromise(
      backfillChatKinds(pgBackfillParts(pool, eveChatAgent(new URL(agentUrl), secret))),
    );

    console.log(
      `backfill:chat-kinds: ${result.evidence} chats raised to evidence by their captures; read ${result.read} sessions and raised ${result.raised} chats from their tools; ${result.unread} sessions could not be read`,
    );
  } finally {
    await pool.end();
  }
}
