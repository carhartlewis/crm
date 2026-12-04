# 0059: A hub task is one task per kind of work, its records as items

**Status:** accepted (2026-12). Amends spec 8.4.1 (Task rules): the rules still plan per subject,
but a subject is an item of its kind's task, not a task of its own. Amends ADR 0054: one more
listener, `task-words`, calls the AI Gateway.

## Context

The hub opened one task per rule and subject: one "Fix <policy>" per unpublished policy, one
"Run a background check for <person>" per person. A new workspace that adopts a framework gets a
policy for each of its areas, so its Tasks list fills with near-identical rows ("Fix Backup
Policy", "Fix Incident Response Policy", …) that are one piece of work: publish and approve the
policies. The user asked for one task per kind of work, everywhere, driven by events, with no
grouping rows (a parent task over per-record tasks was tried and refused), and with words that
the agent writes rather than fixed titles.

## Decision

- **One task per kind of work.** `taskKindOf` (`@comp/compliance/tasks`) gives each rule's
  `subject_ref` a kind: a failing source's goes by source kind (`signal:policy:…` is "Publish and
  approve policies"), a person check's by check kind ("Run background checks"), and every other
  rule is one kind ("Add and renew evidence", "Reconnect apps", "Fix device checks"). The kind's
  task has `subject_ref = kind:<key>`.
- **Records are items, not rows.** The task's `items` column (jsonb, `TaskItem`) holds one entry
  per open record: the rule's title, closing line, assignee, due date, priority, links and when it
  opened. The rules and their planners are unchanged; `TaskWriter` applies their operations to the
  items (`applyItemOps`) under the kind row's lock. The task opens with its first item, shows the
  earliest due date and most urgent priority among them, and closes when the last item goes. A
  closed record is removed; its history is the task's events and the record's own.
- **Event driven.** `task.created` and `task.completed` fire when a kind's task opens and closes;
  `task.items_changed` fires when an open task covers other records.
- **The agent writes the words; the rules decide the work.** `task-words` listens to
  `task.created` and `task.items_changed`. Its `prepare` asks the AI Gateway
  (`TASK_WORDS_MODEL`, default Claude Haiku 5.5) for a title and a short description of the
  records the task covers, checked by a strict `Schema`; `apply` writes them through `TaskWriter`
  only if the task still covers the same records (`words_basis`). Which records a task covers, its
  dates, priority, assignee and closing never come from the model. Without `AI_GATEWAY_API_KEY`,
  or with an answer that does not fit, the kind's fixed words stay. A reopened task starts with the
  fixed words again.
- **Members act on the task.** Reassigning it reassigns its items. Its due date and priority come
  from its items, so the API refuses to set them. A task counts as a member's when it is theirs or
  has an item of theirs. Its sheet lists the records, and each opens its record's sheet. A
  record's own Tasks tab (person, control) and the policy drift view read the items
  (`recordTaskRows`).
- **Moving over.** The `tasks` listener's version rises to 7: every workspace reconciles, which
  cancels and archives the per-record hub tasks from before this decision and rebuilds the kind
  tasks from current rows. Lists show member tasks and kind tasks only.

## Consequences

- One row per kind of work in Tasks, ⌘K and `list_tasks`; the task holds the detail.
- A task has one assignee while its items may have several (each person's manager, each control's
  owner); those members still see it in "My open tasks".
- A new rule needs a kind in `taskKindOf`; the task rules test fails until it has one.
- Rules that count from when a task opened (device checks, policy drift) read the item's
  `opened_at`. Moving over resets it to the reconcile.
