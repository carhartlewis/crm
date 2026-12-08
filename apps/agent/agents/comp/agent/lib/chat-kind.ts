import { CHAT_KIND_TOOLS_MAX, chatKindOfTools, DEFAULT_CHAT_KIND } from "@comp/core/chat";

/** One call as eve's `calls` selector observes it: what it invoked, and how it ended. */
export interface ObservedCall {
  readonly name: string;
  readonly kind: string;
  readonly outcome?: string | undefined;
}

/**
 * The tools a turn ran, once each, for the chat's kind (ADR 0064): tool calls that completed.
 * A call the person refused or that never finished did nothing the chat's row should name.
 */
export function turnTools(calls: readonly ObservedCall[]): string[] {
  const names = new Set<string>();

  for (const call of calls) {
    if (call.kind === "tool" && call.outcome === "completed") names.add(call.name);
  }

  return [...names].slice(0, CHAT_KIND_TOOLS_MAX);
}

/** The report for the API, or null when no tool raises the chat above a plain chat. */
export function chatActivity(sessionId: string, calls: readonly ObservedCall[]) {
  const tools = turnTools(calls);

  return chatKindOfTools(tools) === DEFAULT_CHAT_KIND ? null : { sessionId, tools };
}
