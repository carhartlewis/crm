# ADR 0038: mail is a first-party Gmail sync behind the API

Status: resolved

Write docs/adr/0038. It records direct Gmail API over the Gmail MCP server, External app + CASA, and that the API syncs and matches mail by exact address while the agent judges meaning. It supersedes the mail line of ADR 0024 and amends ADR 0019/0033 with openWorldHint. Update docs/adr/README.md and GLOSSARY.md (mailbox, conversation).

## Comments

- 2026-11-28: Written as **ADR 0040**, not 0038: 0038 (workflows) and 0039 (workflow editor) were taken. The file name of this issue keeps "0038"; read it as 0040. `docs/adr/0040-gmail-sync-behind-the-api.md` records: the Gmail REST API over the Gmail MCP server (and why), an External app with `gmail.send` + `gmail.readonly` (+ `openid email`), verification and CASA, the line "the API syncs and matches exact addresses, the agent judges meaning" (supersedes the mail part of ADR 0024's "Mail and calendar history"), `openWorldHint` makes a non-read-only call risky (adds to ADR 0019/0033), mail keyed per mailbox on Gmail ids with dedupe on the RFC Message-ID (no `activity.email_thread_id` migration: a new conversation starts from a Gmail thread id, and replies to stored Message-IDs join it), and bodies never in the synced activity row (visibility covers bodies only). Status lines of 0019, 0024 and 0033 point to 0040. `docs/adr/README.md` has the 0040 row and notes on 0019/0024; it also fixes the workflows row, which linked `0039-workflows.md` instead of `0038-workflows.md`. `GLOSSARY.md` adds Mailbox, Conversation, Mail sync and Open-world call, and notes on Activity that email bodies are not in the row. The shared-mailbox ownership rule (review #6) stays with issue 05.
