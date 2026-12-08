# 0066: Chats can be shared read-only by link; Overview rows have actions and a selection bar

**Status:** accepted (2026-12). Amends [0048](0048-chats-are-private.md): its rule "A chat is seen
only by the person who started it" now has one exception. The starter can share a chat by link,
and then members of the chat's workspace can read it. Amends
[0063](0063-overview-shows-coming-tasks-and-chats.md): a chat row on Overview has a checkbox, a
visibility chip and a "…" menu, and selected rows get a selection bar.

## Context

A chat is private to its starter (0048). Members want to show a chat to a teammate: what the agent
found, the evidence it captured, or an artifact it published. Today they copy text or take
screenshots. ADR 0018 had shared chats in spaces, where every member could read, send and rename.
0048 removed them because the shared chat shape (`OR space_id IN (subquery)`) could not use an
index.

Overview lists a member's chats by day (0063, 0064). A row is only a link. To pin, move, rename or
delete a chat, the member opens it or finds it in the sidebar. To clean up many chats, they do this
one chat at a time. The user asked for rows like Granola's: a checkbox, a visibility chip and a
"…" button on hover, and a bar for the selected rows.

## Decision

### Share links

- **A chat is private or shared by link.** The new nullable column `chat.shared_at`
  (`timestamptz`) holds the state. Null is private: only the starter sees the chat, as in 0048.
  A time is shared by link: any member of the chat's workspace can read the chat.
- **Who may do what.**

  | Action                                        | Starter | Reader (shared chat) | Other member, or unshared chat |
  | --------------------------------------------- | ------- | -------------------- | ------------------------------ |
  | Read the title, the summary and the history   | yes     | yes                  | Not found                      |
  | Turn sharing on or off                        | yes     | Not found            | Not found                      |
  | Send, rename, delete, change mode, attach     | yes     | Not found            | Not found                      |
  | Use the agent proxy, the browser or the relay | yes     | Not found            | Not found                      |

  A reader is a member of the chat's workspace who is not its starter. The API finds membership
  from the Member row of the active workspace, as `member()` does. A person who is not a member of
  the chat's workspace gets Not found, as for an id that does not exist. A shared chat is readable
  only while its starter is still a member of its workspace: once they leave, are removed or their
  user is deleted, nobody can turn sharing off, so readers get Not found.
- **The starter turns sharing on and off.** `PUT /api/chats/:id/share` takes `{ shared: boolean }`.
  It sets `shared_at` to now (from the Effect `Clock`) or to null, and returns `{ txid }`, as
  update does. It goes through `ownChat`, so a non-starter gets Not found.
- **One summary read for the starter and readers.** `GET /api/chats/:id` returns `{ id, title,
  kind, recordKind, recordId, createdById, starterName, sharedAt, readOnly }`. `starterName` comes
  from the user table and can be null. `sharedAt` is an ISO string or null. `readOnly` is true for
  a reader. A reader does not have the chat in their synced chat collection, so the chat page uses
  this read for the title and the header.
- **Readers read the history through the API only.** `GET /api/chats/:id/history` gives the
  starter the full events, as now. It gives a reader filtered events:
  - User and assistant message text and reasoning stay.
  - `publish_artifact` tool parts stay with their full output. This is how artifacts reach the
    page.
  - Every other tool part keeps its name and state. Its input and output become null. Tool input
    and output can hold data that the starter's connections and permissions gave the agent, such
    as rows from a vendor's system or a captured page.
  - Interaction and approval prompts are dropped or made inert. A reader cannot answer them.

  The filter is a pure function in `apps/api`, with unit tests. The per-chat history cache in the
  key-value store keeps the full events, and the API filters after it reads. A turn that waits on
  the starter keeps its `turn.paused`, without the prompt ids, so the reader's page shows
  "Waiting for _name_" instead of "Working". A reader's history has no session id: the session
  id stays on the server.
- **The API reads the eve stream as the reader.** The read carries the reader's id, name and email
  in the proxy's caller headers. eve 1.5's `GET /eve/v1/session/:id/stream` only runs the route's
  auth and reads the stored lines (`createSessionStreamResponse(request, attachSession(id))`). It
  never hands the caller to the session, so a read cannot change who the session acts as. Check
  this again after every eve upgrade; the code comment at the read says the same.
- **Readers never use the agent proxy.** `forward`, `relayTicket` and the browser paths stay
  starter-only, with no change. The proxy forwards to an eve session that runs with the starter's
  connections, permission mode and browser. A reader who reached it could send messages, answer
  approvals, or see the full tool input and output. A reader's page polls the history read instead
  (every 10 seconds while the page is visible, and on window focus).
- **The chat shape keeps its index.** `chatsSync` adds `shared_at` to its columns, so the starter
  sees the state. Its WHERE clause stays `workspace_id = $1 AND created_by_id = $2` (0048). A
  reader never gets other people's chats in their own list, sidebar or Overview. They open a shared
  chat only from its link.
- **A share link is `/chats/<chatId>?workspace=<workspaceId>`.** Access is checked against the
  active workspace. When a member opens a link while another of their workspaces is active, the
  web switches to the link's workspace first (`switchWorkspace` in `lib/workspaces.ts`, which
  `switchWorkspaceMutation` also calls), then loads the chat. A
  Not found from the API shows the route's Not found page, not its error page.
- **The reader's page is read-only.** The header shows the title from the summary and "Shared by
  _name_ · Read only", with the starter's name. It has no chat menu, no browser button, no composer, no permission
  menu, no run plan, no prompts and no desktop relay. Message actions are only Copy. Artifacts
  open, page, zoom and download, but have no Comment in chat and attach nothing to a message.
- **The starter sees the state.** The chat page's menu has Copy link (which shares the chat
  first) and Stop sharing, and the header shows "Shared" when `shared_at` is set.

### Overview row actions and the selection bar

- **A row has controls beside its link.** A checkbox at the left of the icon shows on row hover
  or focus. It stays visible for every row while any row is selected. At the right, on hover, a
  visibility chip ("Private" with a lock, or "Shared" with a link, and a chevron) opens a menu:
  Private, Shared by link ("Workspace members with the link can read it") and Copy link. A round
  "…" button opens the chat menu: Pin or Unpin, Move to folder, Rename…, Copy link, Stop sharing
  (when shared) and Delete…. The time shows when the row is not hovered. The checkbox and the
  buttons are siblings of the link, never inside it. A selected row has the muted background.
- **The selection bar.** When one or more rows are selected, a pill floats at the bottom centre,
  over the composer: "N selected", × to clear, Add to folder (existing folders, New folder…) and a
  "…" menu with Pin, Copy links and Delete…. Escape clears the selection. The bar respects
  `prefers-reduced-motion`. It is a reusable pattern in `packages/ui/src/patterns/`, with its copy
  in `ui-copy.ts`.
- **Bulk actions never loop single-chat calls.** Delete asks first with `ConfirmDialog`. It deletes all
  selected chats in one TanStack DB transaction, then removes them from the sidebar layout in one
  layout save, then clears the selection. Pin pins the selected chats and never unpins one. Add to
  folder moves all selected chats in one layout save. Pure multi-chat helpers in
  `lib/sidebar-layout.ts` make the new layout. A loop of single-chat calls would lose changes,
  because each call reads the same old layout and the last write wins.
- **Copy links shares too.** Copy link (one chat) and Copy links (many) turn sharing on for each
  chat that is not shared and copy the links, one per line, at once: a browser may refuse a copy
  made after a wait. The copy reports only once sharing is done. If sharing fails, it rolls back,
  the toast says the links won't open for others, and the selection stays to try again. A link
  that Copy link reports as copied opens for a member of the workspace.
- **Shared dialogs and one clipboard helper.** The Rename and New folder dialogs are one exported
  component, used by the sidebar, the chat page and Overview. `lib/clipboard.ts` is the one
  clipboard helper.

## Consequences

- A member can show a chat to a teammate with one link. The teammate reads it, but cannot change
  it or drive the agent.
- `canSee` no longer covers every action. The API has a read check (starter, or a member of the
  workspace when the chat is shared) and an owner check (starter only). Writes, the proxy, the
  relay and file uploads use the owner check.
- A reader does not see live tokens. The page updates at the next poll, at most 10 seconds later.
- A reader sees which tools the agent called, but not their input or output. A reader sees each
  published artifact in full.
- Unsharing stops the next read: the reader's next history read gets Not found. The API cannot
  take back what a reader already downloaded: the transcript in their browser, a downloaded
  artifact or copied text.
- Message attachments are public blob URLs. A reader sees the URL in a message, and anyone with
  that URL can open the file, also after unsharing. The URL was already public before this ADR.
- When the starter leaves the workspace or is removed from it, or their user is deleted
  (`created_by_id` becomes null), nobody can turn sharing off. The read check then also requires the
  starter to be a member of the chat's workspace, so the chat stops opening for readers. If the
  starter joins again, their shared chats open again.
- Each poll of a reader's open page, every 10 seconds, costs one cache read and one eve read from
  the cached cursor, plus a cache write when there are new events. A reader's page stops polling
  once the chat is no longer shared.
- The chat shape and the permission-mode update keep the `(workspace_id, created_by_id)` index.
- Bulk delete, pin and move are one transaction or one layout save, so a bulk action cannot lose
  a chat to a stale layout.
