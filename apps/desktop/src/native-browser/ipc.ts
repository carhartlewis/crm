import { BROWSER_PARTITION, NATIVE_CHAT_KEY } from "@comp/core/desktop";
import { Option, Schema } from "effect";

/*
 * What the renderer may send main about a chat's native browser (ADR 0049), checked before use.
 * IPC arguments are whatever the sender passed; these decoders are the boundary.
 */

const Partition = Schema.String.check(Schema.isPattern(BROWSER_PARTITION));
const ChatKey = Schema.String.check(Schema.isPattern(NATIVE_CHAT_KEY));
const TabId = Schema.String.check(Schema.isPattern(/^[A-F0-9]{32}$/));
const WebContentsId = Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0));

/** A member's browser partition, or null for anything else (the chat's browser isn't native). */
export const decodePartition = (value: string | undefined) =>
  Option.getOrNull(Schema.decodeUnknownOption(Partition)(value));

export const decodeChatKey = Schema.decodeUnknownSync(ChatKey);

export const decodeTabId = Schema.decodeUnknownSync(TabId);

export const decodeWebContentsId = Schema.decodeUnknownSync(WebContentsId);

/** A tab's first page: blank, or a web address. */
export function decodeTabUrl(value: string | undefined) {
  const url = value || "about:blank";

  if (url !== "about:blank" && !/^https?:\/\//i.test(url)) throw new Error("Enter a web address");

  return url;
}
