/**
 * Share links (ADR 0066): a chat's address with its workspace, so a member whose active workspace
 * is another one lands in the right one. Light on purpose: the chat route's guard imports it.
 */

/** The search parameter naming the chat's workspace. */
export const LINK_WORKSPACE = "workspace";

/** `<origin>/chats/<chatId>?workspace=<workspaceId>`. */
export function chatLink(origin: string, chatId: string, workspaceId: string) {
  const url = new URL(`/chats/${encodeURIComponent(chatId)}`, origin);

  url.searchParams.set(LINK_WORKSPACE, workspaceId);

  return url.href;
}

/** The workspace a link names, if it names one. */
export function linkedWorkspace(search: string) {
  return new URLSearchParams(search).get(LINK_WORKSPACE) || null;
}

/**
 * What opening a link does about workspaces: nothing when it names none or the active one,
 * switch when it names another of the member's workspaces, and `elsewhere` when the member
 * isn't in it (the chat is then not found, as it is for anyone outside its workspace).
 */
export function workspaceForLink(
  linked: string | null,
  active: string | null | undefined,
  memberOf: readonly string[],
): "stay" | "switch" | "elsewhere" {
  if (linked === null || linked === active) return "stay";

  return memberOf.includes(linked) ? "switch" : "elsewhere";
}

/** A chat as its share state needs it: the synced row's `shared_at`. */
interface Shareable {
  readonly id: string;
  readonly shared_at?: string | null | undefined;
}

export const isShared = (chat: Shareable) => Boolean(chat.shared_at);

/** The chats a Copy link must share first: those still private. */
export const stillPrivate = (chats: readonly Shareable[]) =>
  chats.flatMap((chat) => (isShared(chat) ? [] : [chat.id]));
