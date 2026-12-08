# 0064: Chats have a kind

**Status:** accepted (2026-12). Amends [0063](0063-overview-shows-coming-tasks-and-chats.md): a
chat row on Overview shows the chat's kind, not only its record's kind or "Chat".

## Context

Overview lists the viewer's chats by day (0063). Every chat without a record showed the same
chat icon and the subtitle "Chat", so a member could not tell a chat that captured evidence from
one that only talked. The synced chat row had only a title, a permission mode and a record. What
a chat did was in its eve session (the tool calls) and in `evidence_capture` (not synced). The
web app cannot read either for each row of a list.

## Decision

- **One kind per chat.** The `chat` table has a `kind` column, synced with the chat. It is one
  of five values, lowest to highest:
  1. `chat`: none of the below. The default.
  2. `research`: the chat searched the web or read or saved a website source (`web_search`,
     `web_fetch`, `read_website_source`, `save_website_source`, and the Comp AI tools
     `connections__comp__read_web_page` and `connections__comp__lookup_company`).
  3. `preview`: the chat published an artifact (`publish_artifact`).
  4. `browser`: the chat used the agent's browser (`browser`).
  5. `evidence`: the chat captured a page as evidence (an `evidence_capture` row from the chat).
- **Highest wins, and a kind only moves up.** A write sets the new kind only when it ranks above
  the stored one, in one SQL statement. Two writes at the same time cannot lower each other. The
  write does not change `last_message_at`, so the chat keeps its place in the list.
- **One shared rule.** `@comp/core/chat` holds `CHAT_KINDS`, `higherChatKind` and
  `chatKindOfTools`. It maps exact tool names, as eve records them, to a kind. The API, the agent
  and the backfill use it.
- **Where the kind is written.**
  - **Agent turn end.** A hook on `turn.settled` sends the turn's completed tool names to
    `POST /api/agent/chats/activity`, for chats from Comp AI only. It sends nothing when no tool
    ranks above `chat`. The reply does not wait for it, and a failure only logs.
  - **Capture upload.** A capture from a chat raises that chat to `evidence`, in the same
    workspace, for the user who started the chat.
  - **Backfill.** A one-time script (`bun run backfill:chat-kinds` in `apps/api`) raises chats
    with a capture to `evidence`, then reads each other chat's eve session and raises its kind
    from the tool calls.
- **On Overview.** A kind above `chat` sets the row's icon and subtitle, and names the chat's
  record after it, such as "Browser · Vendor". A chat of kind `chat` shows its record's kind, such
  as "Vendor", or "Chat". A kind the app does not know reads as `chat`.

## Consequences

- Chats made before this change are `chat` until the backfill runs.
- A kind is a summary, not a history. It says the highest thing a chat did, not when or how
  often. A chat that browsed and then captured evidence shows only "Evidence".
- A new tool that should change a chat's kind needs a line in `chatKindOfTools`.
- eve can drop older finished calls from a long turn's snapshot, so such a turn can report fewer
  tools. The next turn or the backfill raises the kind later.
