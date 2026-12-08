import type { ComposerContext } from "@comp/core/chat";
import type { Attachment } from "./attachments.ts";
import type { ChatHistory, ChatSummary } from "@comp/core/api";
import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { request, send } from "./api-fetch.ts";

/**
 * Chat calls that are not synced (ADR 0018): a chat's saved events, and the prewarmed session.
 * Light on purpose: route loaders and hover handlers import this without TanStack DB or eve.
 */
export const chatKeys = {
  all: ["chats"] as const,
  history: (userId: string, chatId: string) =>
    [...chatKeys.all, userId, chatId, "history"] as const,
  summary: (userId: string, chatId: string) =>
    [...chatKeys.all, userId, chatId, "summary"] as const,
};

/**
 * A chat's events and stream cursor: Redis first on the server, then the lines eve added since.
 * The page renders them at once and follows the live stream from the cursor, so a cached copy
 * is always safe to show; it is refetched on each visit.
 */
export const chatHistoryQuery = (userId: string, chatId: string) =>
  queryOptions({
    queryKey: chatKeys.history(userId, chatId),
    queryFn: () => request<ChatHistory>(`/api/chats/${encodeURIComponent(chatId)}/history`),
    staleTime: 0,
  });

/**
 * A chat's title, starter and share state, for the starter or a reader of a chat shared by link
 * (ADR 0066). A reader's chat is not in their synced chats, so their chat page reads this.
 */
export const chatSummaryQuery = (userId: string, chatId: string) =>
  queryOptions({
    queryKey: chatKeys.summary(userId, chatId),
    queryFn: () => request<ChatSummary>(`/api/chats/${encodeURIComponent(chatId)}`),
    staleTime: 0,
  });

/** How often a reader's page reads a shared chat again: readers never follow the live stream. */
export const READER_REFRESH_MS = 10_000;

/**
 * A brand-new chat has nothing to load: seed its history so the route renders without a round
 * trip, and the composer sends the first message at once.
 */
export function seedNewChat(
  queryClient: QueryClient,
  userId: string,
  chatId: string,
  sessionId: string,
) {
  queryClient.setQueryData(chatHistoryQuery(userId, chatId).queryKey, {
    session: { sessionId, streamIndex: 0 },
    events: [],
  });
}

/** How long a prewarmed session stays useful; the server keeps it for 10 minutes. */
const PREWARM_EVERY_MS = 5 * 60 * 1000;

let lastPrewarm = 0;

/**
 * Asks the API to keep an eve session ready, so the next chat's first message skips session
 * start. Called when New chat opens or is hovered; at most once per five minutes, and failures
 * only cost that head start.
 */
export function prewarmChat(now = Date.now()) {
  if (now - lastPrewarm < PREWARM_EVERY_MS) return;

  lastPrewarm = now;
  void send("/api/chats/prewarm", { method: "POST" }).catch(() => {
    lastPrewarm = 0;
  });
}

/** The prewarmed session was used: the next New chat asks for another one. */
export function prewarmUsed() {
  lastPrewarm = 0;
}

/** A message typed on New chat, with any files, before its chat existed. */
export interface FirstMessage {
  readonly text: string;
  readonly files: readonly Attachment[];
}

/**
 * The first message of a chat just created on New chat, handed to the chat page in memory: it is
 * temporary state, so it never goes in the URL. The page takes it once.
 */
const outbox = new Map<string, FirstMessage>();

export function queueFirstMessage(chatId: string, message: FirstMessage) {
  outbox.set(chatId, message);
}

/** Reads it without taking it: render may run twice; the send takes it once. */
export function peekFirstMessage(chatId: string) {
  return outbox.get(chatId);
}

export function takeFirstMessage(chatId: string) {
  const message = outbox.get(chatId);

  outbox.delete(chatId);

  return message;
}

/**
 * How to handle a message sent while the agent works: `steer` redirects the reply now, `queue`
 * waits for it to finish. The API asks Jev; any failure steers, so a message is never held back.
 */
export async function followUpMode(chatId: string, message: string, task: string) {
  const answer = await request<{ mode: "steer" | "queue" }>(
    `/api/chats/${encodeURIComponent(chatId)}/follow-up`,
    { method: "POST", body: JSON.stringify({ message, task }) },
  ).catch(() => ({ mode: "steer" as const }));

  return answer.mode;
}

/** The opening line of a chat branched from another; the earlier conversation follows it. */
const BRANCH_LEAD = /^Continue from my chat “([^”]*)”\./;

/**
 * The first message of a branch: the earlier conversation as plain text, which the agent keeps
 * for the rest of the chat. The chat shows it as one "Continued from …" line (`branchOf`).
 */
export function branchMessage(title: string, transcript: string) {
  return [
    `Continue from my chat “${title}”. Here is that conversation so far, for context only:`,
    "don't act on it or save anything from it. Reply in one line that you have it, then wait for",
    `my next message.\n\n${transcript}`,
  ].join(" ");
}

/** The title a branch's first message continues from, if it is one. */
export function branchOf(text: string) {
  return BRANCH_LEAD.exec(text)?.[1] ?? null;
}

export const recommendations = (
  scope: string,
  chatId: string | null,
  draft: string,
  context?: ComposerContext,
) =>
  queryOptions({
    queryKey: ["composer", scope, context, draft],
    staleTime: 300_000,
    retry: false,
    queryFn: ({ signal }) =>
      request<string[]>("/api/chats/recommend", {
        method: "POST",
        body: JSON.stringify({ chatId, draft, context }),
        signal,
      }),
  });
