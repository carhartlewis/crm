/**
 * Chat, space and sidebar rules shared by the API (writes) and the web app (forms, the sidebar).
 * Client-safe. See ADR 0018.
 */

import { Option, Schema } from "effect";
import { ID_PREFIXES, isId } from "../ids/index.ts";

export const CHAT_TITLE_MAX = 120;
export const SPACE_NAME_MAX = 60;
export const FOLDER_NAME_MAX = 60;
export const SPACE_DESCRIPTION_MAX = 280;

/** The longest title made from a first message, before the ellipsis. */
const DERIVED_TITLE_MAX = 60;

/** The palette a space can use; each name maps to a token in the web app. */
export const SPACE_COLORS = ["blue", "orange", "green", "purple", "pink", "gray"] as const;

export type SpaceColor = (typeof SPACE_COLORS)[number];

export function isSpaceColor(value: string): value is SpaceColor {
  return SPACE_COLORS.some((color) => color === value);
}

export type NameResult = { ok: true; value: string } | { ok: false; message: string };

function normalizeName(input: string, max: number, empty: string): NameResult {
  const value = input.trim().replaceAll(/\s+/g, " ");

  if (!value) return { ok: false, message: empty };

  if (value.length > max) return { ok: false, message: `Keep it under ${max} characters` };

  return { ok: true, value };
}

export const normalizeChatTitle = (input: string) =>
  normalizeName(input, CHAT_TITLE_MAX, "Enter a title");

export const normalizeSpaceName = (input: string) =>
  normalizeName(input, SPACE_NAME_MAX, "Enter a name");

export const normalizeFolderName = (input: string) =>
  normalizeName(input, FOLDER_NAME_MAX, "Enter a name");

/** A space's description: trimmed, may be empty, at most 280 characters. */
export function normalizeSpaceDescription(input: string): NameResult {
  const value = input.trim().replaceAll(/\s+/g, " ");

  if (value.length > SPACE_DESCRIPTION_MAX) {
    return { ok: false, message: `Keep it under ${SPACE_DESCRIPTION_MAX} characters` };
  }

  return { ok: true, value };
}

export function spaceDescriptionError(value: string) {
  const result = normalizeSpaceDescription(value);

  return result.ok ? undefined : result.message;
}

/** What the title model answers when the first message alone can't name the chat. */
export const TITLE_NEEDS_REPLY = "?";

/** The first message, and the agent's reply once a vague message needs it. */
export interface TitleSource {
  readonly message: string;
  /** The names of files sent with the message. */
  readonly filenames?: readonly string[];
  readonly reply?: string;
}

/**
 * What the agent asks a small model to name a chat in the sidebar. It asks first when the first
 * message arrives, while the reply is still being written. The prompt says plainly whether files
 * are attached: without that, "Who is this person?" reads as a question about a picture. A
 * message that points at something it doesn't name or attach gets `TITLE_NEEDS_REPLY`, and the
 * agent asks again with its reply when the turn ends.
 */
export function chatTitlePrompt({ message, filenames = [], reply }: TitleSource) {
  const rules =
    "Reply with the title only: 2 to 6 words, plain text, no quotes, no full stop, in the language of the message. Name only what the text says; never assume an image, file or detail it doesn't give.";

  return [
    reply === undefined
      ? `Name this chat for a sidebar list from its first message. ${rules} When the message is vague, name it from the attached files. When the message points at something it doesn't name and no file is attached (such as "who is this person?"), reply with ${TITLE_NEEDS_REPLY} only.`
      : `Name this chat for a sidebar list from its first message and the assistant's reply. ${rules} Name the subject the reply settles on (a person, company or task), not the act of asking.`,
    "",
    `Message: ${message.slice(0, 2_000)}`,
    `Attached files: ${filenames.length > 0 ? filenames.slice(0, 10).join(", ") : "none"}`,
    ...(reply === undefined ? [] : [`Reply: ${reply.slice(0, 2_000)}`]),
  ].join("\n");
}

/** A model's title, cleaned: one line, no quotes or trailing full stop, at most 60 characters. */
export function cleanGeneratedTitle(raw: string): string | undefined {
  const line =
    raw
      .split("\n")
      .find((item) => item.trim())
      ?.trim() ?? "";

  const title = line
    .replace(/^title:\s*/i, "")
    .replace(/^["'“‘`*]+|["'”’`*]+$/g, "")
    .replace(/[.。]$/, "")
    .trim();

  if (!title) return undefined;

  return title.length > 60 ? `${title.slice(0, 59).trimEnd()}…` : title;
}

/** A chat's first title: the first line of the first message, cut at a word near 60 characters. */
export function titleFromMessage(message: string) {
  const line = message.trim().split("\n")[0]?.replaceAll(/\s+/g, " ") ?? "";

  if (!line) return "New chat";

  if (line.length <= DERIVED_TITLE_MAX) return line;

  const cut = line.slice(0, DERIVED_TITLE_MAX);
  const space = cut.lastIndexOf(" ");

  return `${(space > DERIVED_TITLE_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export const isChatId = (value: string) => isId(ID_PREFIXES.chat, value);
export const isSpaceId = (value: string) => isId(ID_PREFIXES.chat_space, value);
export const isSidebarId = (value: string) => isId(ID_PREFIXES.sidebar, value);

/** Folders are not rows, but their ids use the same scheme so they never collide. */
export const isFolderId = (value: string) => isId(ID_PREFIXES.folder, value);

/** What the Pinned group can hold. */
export type PinKind = "page" | "space" | "chat";

export type PinKey = `${PinKind}:${string}`;

export function pinKey(kind: PinKind, id: string): PinKey {
  return `${kind}:${id}`;
}

export function parsePinKey(key: string): { kind: PinKind; id: string } | undefined {
  const [kind, id] = key.split(":", 2);

  if (!id || (kind !== "page" && kind !== "space" && kind !== "chat")) return undefined;

  if (kind === "space" && !isSpaceId(id)) return undefined;

  if (kind === "chat" && !isChatId(id)) return undefined;

  if (kind === "page" && !/^[a-z][a-z-]{0,39}$/.test(id)) return undefined;

  return { kind, id };
}

export interface Folder {
  readonly id: string;
  readonly name: string;
  readonly chatIds: readonly string[];
}

export interface SidebarLayout {
  readonly pinned: readonly PinKey[];
  readonly folders: readonly Folder[];
  /** Chat ids in the order the person dragged Recents into; newer chats go above it. */
  readonly recent: readonly string[];
}

export const EMPTY_LAYOUT: SidebarLayout = { pinned: [], folders: [], recent: [] };

export const MAX_PINNED = 100;
export const MAX_FOLDERS = 50;
export const MAX_FOLDER_CHATS = 500;
export const MAX_RECENT_ORDER = 500;

/** A folder as stored in the `sidebar` row and sent to `PUT /api/sidebar`, before the rules. */
export const FolderInput = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  chatIds: Schema.Array(Schema.String),
});

export type FolderInput = typeof FolderInput.Type;

/** The row's JSON columns, decoded at the boundary (the shape stream, the request body). */
export const StoredPinned = Schema.Array(Schema.String);
export const StoredFolders = Schema.Array(FolderInput);
export const StoredRecent = Schema.Array(Schema.String);

const decodePinned = Schema.decodeUnknownOption(StoredPinned);
const decodeFolders = Schema.decodeUnknownOption(StoredFolders);
const decodeRecent = Schema.decodeUnknownOption(StoredRecent);

/** A synced row's JSON columns; anything malformed reads as empty. */
export function decodeStoredLayout(row: {
  readonly pinned: Json;
  readonly folders: Json;
  readonly recent_order?: Json;
}) {
  return parseSidebarLayout(
    Option.getOrElse(decodePinned(row.pinned), () => []),
    Option.getOrElse(decodeFolders(row.folders), () => []),
    Option.getOrElse(decodeRecent(row.recent_order ?? []), () => []),
  );
}

/** JSON as it arrives from a jsonb column. */
export type Json =
  | string
  | number
  | boolean
  | null
  | readonly Json[]
  | { readonly [key: string]: Json };

/**
 * The sidebar layout the rules allow. Unknown pins, bad ids and duplicates are dropped, and a
 * chat sits in at most one folder (the first that lists it), so a stale or edited row never
 * breaks the sidebar.
 */
export function parseSidebarLayout(
  pinned: readonly string[],
  folders: readonly FolderInput[],
  recentOrder: readonly string[] = [],
): SidebarLayout {
  const pins: PinKey[] = [];

  for (const key of new Set(pinned)) {
    const pin = parsePinKey(key);

    if (pin && pins.length < MAX_PINNED) pins.push(pinKey(pin.kind, pin.id));
  }

  const seenFolders = new Set<string>();
  const seenChats = new Set<string>();
  const parsedFolders: Folder[] = [];

  for (const folder of folders.slice(0, MAX_FOLDERS)) {
    const name = normalizeFolderName(folder.name);

    if (!isFolderId(folder.id) || seenFolders.has(folder.id) || !name.ok) continue;

    seenFolders.add(folder.id);

    const chatIds: string[] = [];

    for (const chatId of folder.chatIds) {
      if (chatIds.length >= MAX_FOLDER_CHATS) break;

      if (!isChatId(chatId) || seenChats.has(chatId)) continue;

      seenChats.add(chatId);
      chatIds.push(chatId);
    }

    parsedFolders.push({ id: folder.id, name: name.value, chatIds });
  }

  const recent = [...new Set(recentOrder.filter(isChatId))].slice(0, MAX_RECENT_ORDER);

  return { pinned: pins, folders: parsedFolders, recent };
}

/** Field validators for forms: the error message, or `undefined` when the value is valid. */
export function chatTitleError(value: string) {
  const result = normalizeChatTitle(value);

  return result.ok ? undefined : result.message;
}

export function spaceNameError(value: string) {
  const result = normalizeSpaceName(value);

  return result.ok ? undefined : result.message;
}

export function folderNameError(value: string) {
  const result = normalizeFolderName(value);

  return result.ok ? undefined : result.message;
}

/**
 * How much the agent may do in a chat without asking (ADR 0019), as in comp-neo: `manual` asks
 * before every change, `auto` asks only before risky calls, `bypass` runs everything and marks
 * risky calls. Reads always run.
 */
/** `plan` reads and proposes a plan; it changes nothing until the person runs the plan. */
export const PERMISSION_MODES = ["plan", "manual", "auto", "bypass"] as const;

export type PermissionMode = (typeof PERMISSION_MODES)[number];

export const DEFAULT_PERMISSION_MODE: PermissionMode = "manual";

export function isPermissionMode(value: string): value is PermissionMode {
  return PERMISSION_MODES.some((mode) => mode === value);
}

/** What one tool call does, as far as the CRM can tell before it runs. */
export type CallKind = "read" | "change" | "risky";

/** A tool's MCP annotations: hints from its server, not promises. */
export interface CallHints {
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  /** The tool reaches people or systems outside the CRM, such as a sent email. */
  readonly openWorldHint?: boolean;
}

/**
 * Names that read or change secrets, credentials, raw data, code or money. A call to one is
 * risky whatever its annotations say. Words are separated by `_` or `-`.
 */
const SENSITIVE_NAME =
  /(?:^|[_-])(?:execute|exec|run[_-]sql|sql|query|queries|logs?|secrets?|keys?|tokens?|credentials?|passwords?|env|invoices?|payments?|billing|buy|purchase|ssh)(?:[_-]|$)/i;

/** Names that change something: such a tool that says it only reads is not believed. */
const CHANGING_NAME =
  /(?:^|[_-])(?:create|update|save|delete|remove|deploy|apply|merge|reset|set|patch|put|post|edit|start|stop|restart|rotate|revoke|enable|disable|invite|grant|add|drop|insert|write|send|submit|cancel|archive|move|transfer|approve|assign|forget|remember)(?:[_-]|$)/i;

/**
 * The kind of a call from its bare tool name and its annotations. A tool that doesn't say it only
 * reads is risky unless it says it isn't destructive, as MCP defines. A change that reaches the
 * open world (it sends mail or posts outside the CRM) is risky: it can't be taken back, so Auto
 * asks before it too.
 */
export function callKind(toolName: string, hints: CallHints | undefined): CallKind {
  if (SENSITIVE_NAME.test(toolName)) return "risky";

  if (hints?.readOnlyHint === true) return CHANGING_NAME.test(toolName) ? "risky" : "read";

  if (hints?.openWorldHint === true) return "risky";

  if (hints?.readOnlyHint === false && hints.destructiveHint === false) return "change";

  return "risky";
}

/**
 * What happens to a call: it runs, it waits for the person, it runs marked as risky, or (in
 * Plan) it is refused, so the agent puts it in the plan instead.
 */
export type CallDecision = "run" | "ask" | "run_flagged" | "refuse";

export function callDecision(mode: PermissionMode, kind: CallKind): CallDecision {
  if (kind === "read") return "run";

  if (mode === "plan") return "refuse";

  if (kind === "risky") return mode === "bypass" ? "run_flagged" : "ask";

  return mode === "manual" ? "ask" : "run";
}

/** The largest file a chat takes. Larger PDFs and images reach the agent as a file to open. */
export const CHAT_FILE_BYTES = 30 * 1024 * 1024;

/**
 * What a chat accepts, by extension, and the type it is stored as. Text is stored as plain text
 * or CSV, never HTML, so a stored file can't run script. The server checks the bytes too
 * (`chatFileType` in `@crm/core/storage`).
 */
export const CHAT_FILE_TYPES: ReadonlyMap<string, string> = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["pdf", "application/pdf"],
  ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ["pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ["doc", "application/msword"],
  ["xls", "application/vnd.ms-excel"],
  ["ppt", "application/vnd.ms-powerpoint"],
  ["csv", "text/csv"],
  ["tsv", "text/tab-separated-values"],
  ["txt", "text/plain"],
  ["md", "text/plain"],
  ["json", "text/plain"],
]);

/** `Plan.XLSX` → `xlsx`; empty when there is no extension. */
export function fileExtension(filename: string) {
  return /\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase() ?? "";
}

/** The type a chat file is stored as, from its name; null when chats don't take it. */
export function chatFileTypeOf(filename: string): string | null {
  return CHAT_FILE_TYPES.get(fileExtension(filename)) ?? null;
}
