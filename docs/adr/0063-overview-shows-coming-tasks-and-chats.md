# 0063: Overview shows coming tasks, chats by day and the new-chat composer

**Status:** accepted (2026-12). Amends [0053](0053-comp-ai-compliance-platform.md): its bullet
"Overview is New chat with framework scores" no longer applies. The framework cards were removed
earlier (#18); this ADR records what Overview shows instead. Amended by
[0064](0064-chats-have-a-kind.md): a chat row shows the chat's kind. Amended by
[0066](0066-chats-can-be-shared-read-only-by-link.md): a chat row has a checkbox, a visibility
chip and a "…" menu, and selected rows get a selection bar.

## Context

Overview (`/`) showed only a "What's on your mind?" title and the new-chat composer. The page
told a member nothing about their work. The user asked for a home page like Granola's: the days
ahead in one card, the past conversations under it by day, and a composer at the bottom.

## Decision

- **Coming up.** A card shows today and the next days that have the viewer's open tasks, five
  days at a time. Days without tasks are skipped, however far away the next task is, as on
  Granola. A row is one day: the day's number, month and weekday at the left, and its tasks at the
  right, each with a thin coloured bar, its title, and a quiet line. `<` and `>` move by five days
  with tasks. They show only when there is more than one page, and each is disabled at its end.
- **Which tasks.** Listed tasks (`listedTasks`) that are the viewer's open tasks (`isMyOpenTask`)
  and have a due date. A kind task (0059) is one row, at its own `due_at`, which is the earliest
  of its records. Days are the viewer's local calendar days.
- **Today.** The first page always starts with today, with "No tasks due today" when it has none.
  Open tasks due before today show in today's row, first, as "Overdue" with a destructive bar.
- **The quiet line.** The due time, unless it is the end-of-day default 23:59; for an overdue
  task, "Overdue" and its due day instead. Then the task's source (`taskSourceLabel`), and for a
  kind task the number of records it covers. Parts join with " · ".
- **A task opens its sheet** over Overview (`useOpenRecord`). Rows are buttons.
- **Chats by day.** Under the card, the chats the viewer can see, by the local day of their last
  message, newest first. A row is a link to `/chats/$chatId`: a chat icon, the title, what the
  chat is about (its record's kind, such as "Vendor", or "Chat"), and the time.
- **The composer stays.** The new-chat composer keeps all its behaviour and sticks to the bottom
  of the page. The page scrolls under it. Its hint is "Ask about your controls, evidence, vendors
  or risks." The title "What's on your mind?" goes.
- **Data before render.** The loader starts the task sync through a dynamic import, as Tasks
  does, beside the chat and framework syncs. The grouping is pure (`lib/overview.ts`) and takes
  `now` from the shared minute clock, so a day changes at midnight without an effect.

## Consequences

- Overview reads the task and chat collections. Both were already synced for the sidebar (the
  Tasks count and Recents), so the page adds no request.
- A member sees overdue and coming work on the first page they open.
- A chat row names its record's kind, not the record. The record's name needs every record
  collection, which Overview does not load.
- The chat list is not limited. A member with many chats scrolls a long page.
