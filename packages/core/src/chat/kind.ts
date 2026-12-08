/**
 * A chat's kind (ADR 0064): what the chat did, as one word for its row on Overview. The API
 * stores it on the chat row; the agent reports tool names when a turn ends, and a capture upload
 * raises it to `evidence`. Client-safe.
 */

/** Lowest to highest. A chat's kind only moves up this list, never down. */
export const CHAT_KINDS = ["chat", "research", "preview", "browser", "evidence"] as const;

export type ChatKind = (typeof CHAT_KINDS)[number];

export const DEFAULT_CHAT_KIND: ChatKind = "chat";

export function isChatKind(value: unknown): value is ChatKind {
  return CHAT_KINDS.some((kind) => kind === value);
}

/** A kind's place in `CHAT_KINDS`: higher wins. */
export const chatKindRank = (kind: ChatKind) => CHAT_KINDS.indexOf(kind);

/** The higher of two kinds. */
export function higherChatKind(a: ChatKind, b: ChatKind): ChatKind {
  return chatKindRank(b) > chatKindRank(a) ? b : a;
}

/** The kinds a chat of `kind` can still be raised from: every kind ranked below it. */
export function chatKindsBelow(kind: ChatKind): readonly ChatKind[] {
  return CHAT_KINDS.slice(0, chatKindRank(kind));
}

/**
 * The agent's tool names, as eve records them on a call: an authored tool is its file name in
 * `agent/tools/`, a connection tool is `<connection>__<app>__<tool>`. A capture made with the
 * browser raises the chat to `evidence` at upload, not here.
 */
const TOOL_KINDS: ReadonlyMap<string, ChatKind> = new Map<string, ChatKind>([
  ["browser", "browser"],
  ["publish_artifact", "preview"],
  ["web_search", "research"],
  ["web_fetch", "research"],
  ["read_website_source", "research"],
  ["save_website_source", "research"],
  ["connections__comp__read_web_page", "research"],
  ["connections__comp__lookup_company", "research"],
]);

/** The longest tool list one report carries, and the longest tool name in it. */
export const CHAT_KIND_TOOLS_MAX = 200;
export const CHAT_KIND_TOOL_NAME_MAX = 200;

/** The kind the tools a chat called make it: the highest kind among them, or `chat`. */
export function chatKindOfTools(toolNames: Iterable<string>): ChatKind {
  let kind: ChatKind = DEFAULT_CHAT_KIND;

  for (const name of toolNames) {
    const tool = TOOL_KINDS.get(name);

    if (tool) kind = higherChatKind(kind, tool);
  }

  return kind;
}
