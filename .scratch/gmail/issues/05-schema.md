# Schema: mailbox state, email messages, outbound email, never-log

Status: resolved
Blocked by: 01

Prisma 8 migration (load the prisma-8 skill). Mailbox state 1:1 with the gmail connection (history_id, address, granted scopes, status); email_message keyed (workspace, rfc message id); mailbox_message (mailbox, gmail message id, gmail thread id); outbound_email; email_never_log. ID_PREFIXES. Decide the shared-mailbox ownership rule (review #6).

## Comments

- 2026-11-28: Built. Migration `packages/core/migrations/app/20261128T2054_gmail_mail` (planned with `prisma migration plan`, applied to the local database with `turbo run db:migrate --filter=@crm/core`; `prisma db verify` passes). Tables:
  - `mailbox`: 1:1 with the better-auth Google `account` row (`account_id` unique, cascade), `user_id`, `address`, `google_sub` (unique), `granted_scopes text[]`, `history_id`, `status` (`active` | `needs_reconnect` | `paused`), `last_synced_at`, `last_error`. No tokens: they stay in `account` (product decision: Gmail comes from Google sign-in).
  - `email_message`: unique `(workspace_id, message_id)`; direction, from, to/cc (`text[]`), subject, snippet, sent at, owner user (set null), activity (set null), `body_key`, `has_attachments`.
  - `mailbox_message`: mailbox, workspace, Gmail message id, Gmail thread id, email message. **Decided differently:** the key is `(mailbox_id, gmail_message_id, workspace_id)`, not `(mailbox_id, gmail_message_id)`, because one mailbox logs into each of its owner's workspaces, and each workspace has its own `email_message` copy. Also unique `(email_message_id, mailbox_id)` and index `(workspace_id, mailbox_id, gmail_thread_id)`.
  - `outbound_email`: status (`draft` | `sending` | `sent` | `failed` | `unknown`), mailbox (set null), created by, record kind/id, to/cc, subject, html, text, `in_reply_to_id` (email message), `gmail_message_id`, plus `gmail_thread_id`, `email_message_id` (the logged copy), `error` and `sent_at`.
  - `email_never_log`: workspace, nullable user, pattern, `created_by_id`. Unique `(workspace_id, user_id, pattern)` plus a partial unique index on `(workspace_id, pattern)` where `user_id IS NULL`, because Postgres treats null user ids as distinct.
- Shared-mailbox rule (review #6): ADR 0041 (`docs/adr/0041-one-mailbox-per-google-sign-in.md`). One mailbox per better-auth Google account, so one owner by construction (better-auth links a Google account to one user). It logs into every workspace its owner belongs to; two members' mailboxes log one message once per workspace through the Message-ID key. ADR 0040's status and the glossary's Mailbox entry point to it.
- `ID_PREFIXES`: `mailbox` `mbx`, `email_message` `eml`, `outbound_email` `out`, `email_never_log` `enl`; `mailbox_message` is in `ID_EXEMPTIONS`.
- `@crm/core/email` gained `MAILBOX_STATUSES`, `EMAIL_DIRECTIONS` and `OUTBOUND_EMAIL_STATUSES` with Schemas; a test checks the column defaults against `contract.json`.
- Not done here: no Electric shape for `mailbox` yet (issue 06/07), no `encryptOAuthTokens` change (the sign-in issue), and no `activity` change (ADR 0040 keeps `email_thread_id` as the Gmail thread id).
- 2026-11-28 (review): The re-planned migration `20261128T2057_gmail_mail` had put the mailbox back on a Gmail `connection` row (`connection_id`, `workspace_id`, unique `(workspace_id, google_sub)`). That breaks the product decision: Gmail access comes from better-auth Google sign-in, with the tokens encrypted in `account`. Fixed:
  - `mailbox` links to `account` again (`account_id` unique, cascade), has no `workspace_id`, and `google_sub` is unique. `Connection.mailbox` is gone; `Account.mailbox` is back.
  - `mailbox_message` has `workspace_id` again, with the key `(mailbox_id, gmail_message_id, workspace_id)`, a workspace foreign key, and a foreign key on `(email_message_id, workspace_id)` to `email_message (id, workspace_id)` (new unique), so a row cannot point at another workspace's copy. Unique `(email_message_id, workspace_id, mailbox_id)`; index `(workspace_id, mailbox_id, gmail_thread_id)`.
  - Re-emitted the contract and re-planned the migration from `b333b9e` as `20261128T2059_gmail_mail` (to `1f9f725`); `2057` and its orphan snapshot `11d5144f` are removed. The local database (empty Gmail tables) moved from `11d5144f` to `1f9f725` with `prisma db update` (no reset); `db verify` passes and `db migrate` is a no-op.
  - Tests in `email.test.ts` check the account link, that the mailbox has no workspace, connection or token columns, the placement key and the same-workspace foreign key. ADR 0041 notes the key and that there is no Gmail connection row.
