# 0048: Chats are private; spaces are gone

**Status:** accepted (2026-11). Completes the follow-up in
[0034](0034-remove-spaces-from-the-app.md). Supersedes what remained of
[0018](0018-chats-spaces-and-folders.md) (shared chats in spaces) and
[0020](0020-space-membership.md) (space membership). Amended by
[0066](0066-chats-can-be-shared-read-only-by-link.md): the starter can share a chat read-only by
link with the members of its workspace.

## Context

ADR 0034 took spaces out of the web app but kept them in the API and the schema, so a chat already
in a space stayed visible to that space's members. That left a second visibility rule in `canSee`,
the `chatSpaces` endpoints and shapes, and a chat shape (`created_by_id = $2 OR space_id IN
(SELECT … FROM chat_space_member …)`) that no index can serve: Postgres can't combine an index
scan with a subquery in an `OR`, so every snapshot read all of a workspace's chats. Nobody can
make or join a space any more, so the rule only served old rows.

## Decision

- **A chat is seen only by the person who started it.** `canSee` is `created_by_id = user`. Anyone
  else gets Not found for every chat action, as for an id that does not exist.
- **The chat shape is `workspace_id = $1 AND created_by_id = $2`**, served by the
  `(workspace_id, created_by_id)` index. A permission-mode change (ADR 0033) updates the person's own
  chats through the same index.
- **Spaces are removed from the API, `@crm/core` and the schema.** The `chatSpaces` endpoints, the
  space shapes, `spaceId` on chat create and update, `SPACE_COLORS` and the space name rules, the
  `spc` id prefix, and the `space` pin kind are gone.
- **The migration keeps every chat and makes it private.** It drops `chat.space_id`,
  `chat_space_member` and `chat_space`; the chats themselves stay with their starters.
- **Old data and links still work.** `space:` pins in a stored sidebar are dropped on read (server and
  web), and `/spaces` URLs still redirect to New chat.

## Consequences

- A teammate's chat that was in a space you joined is no longer visible to you; its starter keeps it.
- Space names, descriptions and memberships are deleted with their tables.
- The chat shape snapshot and the mode update use an index instead of scanning a workspace's chats.
