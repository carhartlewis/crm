# 0034: Remove spaces from the app

**Status:** accepted (2026-11). Supersedes the UI parts of
[0018](0018-chats-spaces-and-folders.md) and [0020](0020-space-membership.md). Its follow-up is
done in [0048](0048-chats-are-private.md): spaces are gone from the API and the schema.

## Context

ADR 0018 put chats in private or shared spaces. ADR 0020 let people find, join, pin and leave
spaces. Spaces added a page, a sidebar row and group, a picker on New chat, a ⌘K section, a
create sheet and a "Move to space" menu. This made the sidebar longer and the chat model harder
to explain. Folders and pins already let a person arrange their own chats.

## Decision

- **The web app does not show, make or join spaces.** We removed the `/spaces` pages (their
  URLs now redirect to New chat, so old links and history entries still work), the
  Spaces row and group in the sidebar, the space picker on New chat, the ⌘K section and "New
  space", the `?create=space` sheet, "Move to space" in the chat menu, the space label in the
  chat header, and the `SpaceDot` component and its colours.
- **New chats are private.** The web app sends `spaceId: null` when it starts a chat, and it
  never changes a chat's space. A branch ("New chat from here") is private too.
- **The sidebar is New chat, Pinned (pages), Pinned chats, Folders and Recents.** ⌥1–⌥9 run
  through the pinned pages, then the pinned chats. Recents holds only the chats you started that
  are not pinned and not in a folder.
- **Old data stays readable.** The sidebar drops `space:` pins when it reads the pinned order,
  and the next save removes them from the `sidebar` row. Device snapshots saved with spaces still
  decode: the extra keys are ignored.
- **The API and the schema keep spaces for now.** `chat_space`, `chat_space_member`,
  `chat.space_id`, the `chatSpaces` endpoints and their shapes do not change. A chat that is
  already in a space stays visible to that space's members (`canSee`), so ⌘K still finds it.

## Consequences

- The sidebar and New chat are simpler, and the chat chunk is smaller.
- A teammate's chat in a space you joined no longer shows in Recents. ⌘K still finds it.
- Nobody can make a shared chat private from the app until the API work is done.
- Follow-up: remove spaces from the API, the agent, `@crm/core/chat` and the schema, with a
  migration that keeps each chat and makes it private.
