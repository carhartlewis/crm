/** The chats service's pure rules: who sees a chat, which agent paths pass, and the Kv keys. */
import { AgentUnavailable, Invalid, NoActiveWorkspace, NotFound } from "@comp/core/api";
import { DEFAULT_PERMISSION_MODE } from "@comp/core/chat";
import { createHash } from "node:crypto";
import { Schema } from "effect";
import type { AgentCaller } from "./chat-caller.ts";
import type { ChatRow } from "./chats-store.ts";

/** Who is acting: the session user (as the agent sees them) and the session's active workspace. */
export interface ChatActor extends AgentCaller {
  readonly activeWorkspaceId: string | null;
}

/** How long creating a chat waits to confirm its prewarmed session still exists. */
export const PREWARM_CHECK_MS = 1000;

/** How long a prewarmed session waits for its chat. */
export const PREWARM_TTL_SECONDS = 10 * 60;

/** How long a chat's events stay in Redis after the last read. */
export const HISTORY_TTL_SECONDS = 7 * 24 * 60 * 60;

/**
 * How long a history read waits for eve. A busy or restarting agent can hold the read for tens
 * of seconds; the page shows the cached events and follows the stream for the rest.
 */
export const HISTORY_READ_WAIT_MS = 1500;

/** Larger histories are read from eve each time instead of cached. */
export const HISTORY_CACHE_MAX_BYTES = 2_000_000;

/** How long the composer waits for Jev to pick a prompt. */
export const RECOMMEND_WAIT_MS = 2500;

export const prewarmKey = (workspaceId: string, userId: string) =>
  `chat:prewarm:${workspaceId}:${userId}`;

export const historyKey = (chatId: string) => `chat:history:${chatId}`;

export const notFound = () => new NotFound({ message: "Chat not found" });
export const noWorkspace = () => new NoActiveWorkspace({ message: "Open a workspace first" });

export const agentDown = () =>
  new AgentUnavailable({ message: "The assistant isn't available right now. Try again soon." });

export const badMode = () =>
  new Invalid({ message: "Choose Plan, Manual, Auto or Bypass permissions" });

/**
 * Who uses a chat (ADR 0048): only the person who started it sends to it, changes it, attaches
 * files and reaches its browser. The chat shape uses the same rule (`chatsSync`).
 */
export const canSee = (chat: ChatRow, userId: string) => chat.createdById === userId;

/**
 * Who reads a chat (ADR 0066): its starter, and while it is shared by link, any member of its
 * workspace (callers check the workspace). Readers read its summary and history, nothing else.
 */
export const canRead = (chat: ChatRow, userId: string) =>
  canSee(chat, userId) || (chat.sharedAt !== undefined && chat.sharedAt !== null);

export const decodeCachedHistory = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ streamIndex: Schema.Number, events: Schema.Array(Schema.Unknown) }),
  ),
);

/**
 * The path a proxied request may take: one session's messages, stream, Stop, compact and clear.
 * Never session creation, and never end or reset, which would retire the chat's session.
 */
export function proxiedSession(path: string): string | undefined {
  const match =
    /^\/eve\/v1\/session\/([^/]+)(?:\/(?:stream|cancel|compact|clear))?$/.exec(path) ??
    /^\/eve\/v1\/browser\/([^/]+)\/(?:stream|action|relay\/up|relay\/down|relay\/ws|view\/ws)$/.exec(
      path,
    );

  return match?.[1] ? decodeURIComponent(match[1]) : undefined;
}

/**
 * A browser socket on the agent that takes a ticket: the desktop relay's (ADR 0045) and the
 * pane's view socket (ADR 0047).
 */
export const isRelaySocketPath = (path: string) =>
  /^\/eve\/v1\/browser\/[^/]+\/(?:relay|view)\/ws$/.test(path);

/**
 * The socket a ticket request names: `POST …/relay/ticket` (or `…/view/ticket`) on a chat's
 * browser asks for a ticket to `…/relay/ws` (or `…/view/ws`). Null for any other path.
 */
export const relayTicketSocketPath = (path: string) => {
  const ticket = /^(\/eve\/v1\/browser\/[^/]+\/(?:relay|view))\/ticket$/.exec(path);

  return ticket?.[1] ? `${ticket[1]}/ws` : null;
};

/**
 * How long one desktop relay socket lasts before the desktop gets a new ticket and connects
 * again (ADR 0045). The ticket runs the full chat check, so access is checked at least this often.
 */
export const RELAY_SOCKET_LIFETIME_MS = 60_000;

/** How long a relay ticket can wait to be used. */
export const RELAY_TICKET_TTL_SECONDS = 30;

export const relayTicketKey = (ticket: string) =>
  `chat:relay-ticket:${createHash("sha256").update(ticket).digest("hex")}`;

export const relayGrant = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      chatId: Schema.String,
      sessionId: Schema.String,
      id: Schema.String,
      name: Schema.String,
      email: Schema.String,
      workspaceId: Schema.String,
    }),
  ),
);

/** The desktop relay's paths, which it calls for every batch of browser traffic. */
export const isRelayPath = (path: string) =>
  /^\/eve\/v1\/browser\/[^/]+\/relay\/(?:up|down)$/.test(path);

/** How long an allowed relay check is kept (ADR 0043). Sign-out still applies at once. */
export const RELAY_ACCESS_TTL_SECONDS = 30;

export const relayAccessKey = (actor: ChatActor, chatId: string) =>
  `chat:relay-access:${actor.id}:${actor.activeWorkspaceId ?? ""}:${chatId}`;

export const relayAccess = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ sessionId: Schema.String, workspaceId: Schema.String })),
);

/** The caller as the agent sees them, acting in `workspaceId` (the chat's workspace). */
export const callerIn = (
  actor: ChatActor,
  workspaceId: string | null,
  permissionMode?: string,
  chat?: ChatRow,
): AgentCaller => {
  const caller = {
    id: actor.id,
    name: actor.name,
    email: actor.email,
    workspaceId,
    permissionMode: permissionMode ?? DEFAULT_PERMISSION_MODE,
  } satisfies AgentCaller;

  // A chat from a record sheet tells the agent which record it is about (ADR 0024).
  if (!chat?.recordKind || !chat.recordId) return caller;

  return { ...caller, record: { kind: chat.recordKind, id: chat.recordId } };
};
