/**
 * The chats service's agent side: a chat's history, the agent proxy, and the desktop relay's
 * tickets (ADR 0018, 0043, 0045). The `Chats` layer builds these with its dependencies. Readers of
 * a shared chat (ADR 0066) reach only `history`; the proxy and the relay stay its starter's.
 */
import { randomBytes } from "node:crypto";
import { Effect, Option } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import type { AgentCaller } from "./chat-caller.ts";
import type { ChatsDeps } from "./chats-access.ts";
import {
  agentDown,
  callerIn,
  type ChatActor,
  decodeCachedHistory,
  HISTORY_CACHE_MAX_BYTES,
  HISTORY_READ_WAIT_MS,
  HISTORY_TTL_SECONDS,
  historyKey,
  isRelayPath,
  isRelaySocketPath,
  notFound,
  proxiedSession,
  RELAY_ACCESS_TTL_SECONDS,
  RELAY_TICKET_TTL_SECONDS,
  relayAccess,
  relayAccessKey,
  relayGrant,
  relayTicketKey,
} from "./chats-rules.ts";
import type { ChatRow } from "./chats-store.ts";
import { readerEvents } from "./reader-events.ts";

export function chatsProxy({ store, agent, kv, visibleChat, readableChat }: ChatsDeps) {
  /** The chat's whole history: the Kv cache (per chat, never filtered) plus what eve has since. */
  const fullHistory = Effect.fnUntraced(function* (actor: ChatActor, chat: ChatRow) {
    const cached = Option.getOrNull(decodeCachedHistory(yield* kv.get(historyKey(chat.id))));
    const from = cached?.streamIndex ?? 0;
    const saved = cached?.events ?? [];
    const kept = { session: { sessionId: chat.sessionId, streamIndex: from }, events: [...saved] };

    if (!agent) return kept;

    // A reader reads as themselves: their id, name and email go to eve in the caller headers.
    // eve 1.5's `GET /eve/v1/session/:id/stream` only checks the route's auth (`compProxy`) and
    // reads the stored lines (`createSessionStreamResponse(request, attachSession(id))`); it never
    // hands the caller to the session, so a read can't change who the session acts as. Check
    // this again after an eve upgrade (ADR 0066).
    const fresh = yield* agent
      .readEvents(callerIn(actor, chat.workspaceId), chat.sessionId, from)
      .pipe(Effect.option, Effect.timeoutOption(HISTORY_READ_WAIT_MS), Effect.map(Option.flatten));

    // The agent is down or slow: show what we have; the page follows the stream from there.
    if (Option.isNone(fresh)) return kept;

    const events = [...saved, ...fresh.value.events];
    const value = JSON.stringify({ streamIndex: fresh.value.streamIndex, events });

    if (value.length <= HISTORY_CACHE_MAX_BYTES) {
      yield* kv.set(historyKey(chat.id), value, HISTORY_TTL_SECONDS);
    }

    return { session: { sessionId: chat.sessionId, streamIndex: fresh.value.streamIndex }, events };
  });

  /** The starter gets every event; a reader of a shared chat gets `readerEvents` (ADR 0066). */
  const history = Effect.fn("Chats.history")(function* (actor: ChatActor, id: string) {
    const chat = yield* readableChat(actor, id);
    const full = yield* fullHistory(actor, chat);

    if (chat.createdById === actor.id) return full;

    // The session id stays on the server (`chatsSync`): a reader's page renders from the events
    // and never opens the session, so it gets an empty id.
    return {
      session: { sessionId: "", streamIndex: full.session.streamIndex },
      events: readerEvents(full.events),
    };
  }, dieOnStoreError);

  const forward = Effect.fn("Chats.forward")(function* (
    actor: ChatActor,
    chatId: string,
    path: string,
    request: Request,
  ) {
    const relay = isRelayPath(path);

    // The relay checked out in the last 30 s: skip the membership and chat reads.
    if (relay && agent) {
      const cached = Option.getOrNull(relayAccess(yield* kv.get(relayAccessKey(actor, chatId))));

      if (cached && cached.sessionId === proxiedSession(path)) {
        return yield* agent
          .forward(callerIn(actor, cached.workspaceId), path, request)
          .pipe(Effect.mapError(agentDown));
      }
    }

    const chat = yield* visibleChat(actor, chatId);

    // Only the chat's own session, and never `POST /eve/v1/session` (creation).
    if (proxiedSession(path) !== chat.sessionId) return yield* notFound();

    if (path.startsWith("/eve/v1/browser/") && chat.createdById !== actor.id) {
      return yield* notFound();
    }

    if (!agent) return yield* agentDown();

    if (relay) {
      yield* kv.set(
        relayAccessKey(actor, chatId),
        JSON.stringify({ sessionId: chat.sessionId, workspaceId: chat.workspaceId }),
        RELAY_ACCESS_TTL_SECONDS,
      );
    }

    const isMessage = request.method === "POST" && path.endsWith(chat.sessionId);

    const response = yield* agent
      .forward(callerIn(actor, chat.workspaceId, chat.permissionMode, chat), path, request)
      .pipe(Effect.mapError(agentDown));

    if (isMessage && response.ok) yield* store.touch(chatId);

    return response;
  }, dieOnStoreError);

  const relayTicket = Effect.fn("Chats.relayTicket")(function* (
    actor: ChatActor,
    chatId: string,
    path: string,
  ) {
    const chat = yield* visibleChat(actor, chatId);

    if (
      !isRelaySocketPath(path) ||
      proxiedSession(path) !== chat.sessionId ||
      chat.createdById !== actor.id
    ) {
      return yield* notFound();
    }

    if (!agent) return yield* agentDown();

    const ticket = randomBytes(32).toString("base64url");

    yield* kv.set(
      relayTicketKey(ticket),
      JSON.stringify({
        chatId,
        sessionId: chat.sessionId,
        id: actor.id,
        name: actor.name,
        email: actor.email,
        workspaceId: chat.workspaceId,
      }),
      RELAY_TICKET_TTL_SECONDS,
    );

    return { ticket };
  }, dieOnStoreError);

  const redeemRelayTicket = Effect.fn("Chats.redeemRelayTicket")(function* (
    ticket: string,
    chatId: string,
    path: string,
  ) {
    const stored = ticket
      ? yield* kv.take(relayTicketKey(ticket)).pipe(Effect.orElseSucceed(() => null))
      : null;

    const grant = Option.getOrNull(relayGrant(stored));

    if (!grant || grant.chatId !== chatId || grant.sessionId !== proxiedSession(path)) {
      return Option.none<AgentCaller>();
    }

    return Option.some(
      callerIn(
        {
          id: grant.id,
          name: grant.name,
          email: grant.email,
          activeWorkspaceId: grant.workspaceId,
        },
        grant.workspaceId,
      ),
    );
  });

  const relaySocket = Effect.fn("Chats.relaySocket")(function* (caller: AgentCaller, path: string) {
    if (!agent) return yield* agentDown();

    return yield* agent.socket(caller, path);
  });

  return { history, forward, relayTicket, redeemRelayTicket, relaySocket };
}
