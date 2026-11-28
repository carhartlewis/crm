# Schema: mailbox state, email messages, outbound email, never-log

Status: open
Blocked by: 01

Prisma 8 migration (load the prisma-8 skill). Mailbox state 1:1 with the gmail connection (history_id, address, granted scopes, status); email_message keyed (workspace, rfc message id); mailbox_message (mailbox, gmail message id, gmail thread id); outbound_email; email_never_log. ID_PREFIXES. Decide the shared-mailbox ownership rule (review #6).
