# 0040: Mail is a first-party Gmail sync behind the API

**Status:** accepted (2026-11). Superseded in part by [0041](0041-one-mailbox-per-google-sign-in.md):
Gmail tokens come from Google sign-in, not from Connections. Supersedes the "Mail and calendar
history" line of [0024](0024-fields-money-views-intel-tracking.md) for mail (calendar is not changed). Adds a call
kind rule to [0019](0019-chat-permission-modes.md) and [0033](0033-one-permission-mode-per-person.md).
Spec: `.scratch/gmail/spec.md`, with the design review `.scratch/gmail/review.md`, which wins
where they differ.

## Context

Members want to send mail from a record and see the mail they exchange with contacts on that
record, as HubSpot does. ADR 0024 said that mail history comes from the agent: it reads the
member's connected apps through the gateway and logs one activity per thread with
`crm__log_email`. That gives no background sync, no send from the CRM, and no log of mail that
nobody asked the agent about.

Google offers two ways in:

- **Google's Gmail MCP server** (`gmailmcp.googleapis.com`). It gives ready tools, but it has no
  `users.watch` or `history.list`, so the only sync is polling a search. It builds every header
  itself (no display name, `Reply-To`, `In-Reply-To` or `References`). It removes images that are
  not `cid:`. It stops unattended sends to external addresses behind an approval prompt, so
  scheduled sends and sequences stall. It also needs a registered client, a secret and stored
  refresh tokens (no dynamic registration), which breaks the ADR 0013 catalog rule that OAuth is
  discovered and nothing is per app. Its scopes are the same restricted Gmail scopes.
- **The Gmail REST API with our own OAuth client.** We build the MIME, so we control headers and
  threading. `history.list` gives incremental sync. Sends run as server jobs with the stored
  token. We choose the scopes.

## Decision

- **Use the Gmail REST API directly, not the Gmail MCP server.** Every send and every sync goes
  through the API with our own Google OAuth client, in a separate Google Cloud project from
  sign-in, so sign-in never becomes the restricted app. Gmail is not a catalog app. It reuses
  `Connections` (state, sealed tokens, the Settings → Connections card) through an OAuth override
  on its catalog entry (client id and secret). Gmail scopes are never added to better-auth's
  Google sign-in. The Gmail MCP server can come later as an optional extra for reading the inbox
  in chat; it is not the send or sync path.
- **External app, `gmail.send` + `gmail.readonly`** (plus `openid email` to identify the
  mailbox). Customers connect their own mailboxes, so the consent screen is External, and
  `gmail.readonly` needs restricted-scope verification and CASA. Never run in Testing status for
  real use: its refresh tokens expire after 7 days. The code checks the scopes the token grants:
  when granular consent drops `gmail.readonly`, the mailbox only sends and logs the mail the CRM
  sent.
- **The API syncs and matches; the agent judges meaning.** This is the line between them:
  - The API moves and stores mail and makes exact, deterministic joins: a party whose address is
    the exact `contact.email`, or a message that replies to a stored message (`In-Reply-To`,
    `References`). It polls `history.list` per mailbox on a BullMQ queue (Pub/Sub push comes
    later), fetches the full message only on a match, and logs it. It never decides what a
    message means and never creates a contact.
  - The agent decides everything else: unknown senders, new contacts (ADR 0032), signature facts,
    follow-up tasks and what Jev keeps (ADR 0021). It reads mail and sends it only through
    `crm__` email tools on the gateway, which call the same `Mail` service as the composer.
  - This is the "agentic-first" rule applied to mail, not an exception to it: an exact address
    match is a lookup, like the exact LinkedIn and email match in ADR 0032, not a judgement.
- **Sends that leave the CRM are risky.** `CallHints` gains `openWorldHint`. A call that does not
  say it only reads and says `openWorldHint: true` is `risky` whatever its other hints: Manual and
  Auto ask, Bypass runs it flagged, Plan refuses. Without this, an honest
  `readOnlyHint: false, destructiveHint: false` sorts as `change`, and Auto would send external
  mail without asking. That matters more because the agent reads inbound mail, and an email can
  try to make it send mail. `crm__send_email`, `crm__reply_email` and later scheduled sends carry
  `openWorldHint: true`. The rule ships before any send tool.
- **Mail is keyed per mailbox on Gmail ids, and messages dedupe on the RFC Message-ID.**
  - Where a message sits in a member's Gmail is `(mailbox, Gmail message id, Gmail thread id)`.
  - A message is stored once per workspace, keyed on its normalised `Message-ID` header. When two
    members' mailboxes hold the same message, the second only adds where it sits. Received mail
    has a reliable Message-ID; Gmail can replace the Message-ID of mail we send, so a send records
    the Gmail `id` from the send response in the same step that marks it sent.
  - A message whose Message-ID, `In-Reply-To` or `References` matches a stored message joins that
    message's activity. Any other message starts an activity keyed by its Gmail thread id, the
    same form `crm__log_email` already writes, so `activity.email_thread_id` keeps one meaning
    and needs no migration. A conversation key across mailboxes can come later.
- **Bodies never go in the synced `activity` row.** Electric sends every activity column to
  every member of the workspace, so it cannot hide a row's content per person. The activity row
  holds metadata only (direction, subject, message count, times and linked records). Bodies (and
  snippets) live in private storage and in the database, served by `GET /api/mail/*`, which
  checks the workspace's visibility setting in the API. The visibility setting therefore covers
  bodies only, and the settings page says so.

## Consequences

- One API path (`Mail.send`) serves the composer, the agent, and later scheduled sends,
  sequences and the workflows `crm.email` step. Each send writes the message and its activity in
  one transaction and returns the txid.
- The API owns tokens, quotas, retries and send limits for Gmail. Tokens stay sealed in the API
  (ADR 0013); the mailbox shape never syncs credentials.
- Verification and the annual CASA review are a cost of `gmail.readonly`. Until verification
  ends, the External app is limited to 100 users in its lifetime.
- `crm__log_email` stays for apps other than Gmail. For Gmail it must write the same Gmail thread
  id the sync uses, or retire, so the agent and the sync do not log one thread twice.
- Two members on one conversation can still get two activities when neither mailbox has a
  message the other stored. A cross-mailbox conversation key fixes that later.
- Agent instructions mark mail bodies as untrusted content.
