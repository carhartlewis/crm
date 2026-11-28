# Gmail: connect, send and log mail like HubSpot

Status: open

## Decisions (2026-11-28)

- **Direct Gmail REST API with our own Google OAuth client.** The Gmail MCP server is not in the catalog for this work (see section 1).
- **Customers connect their own mailboxes.** The consent screen is External. Start Google verification (sensitive + restricted) and CASA now. Pilot as External, in production status and unverified (100-user lifetime cap). Never use Testing status, because refresh tokens expire after 7 days.
- **Scopes from day one: `gmail.send` + `gmail.readonly`** (+ `openid email`). The code must still work when granular consent drops `gmail.readonly` (send only, and log CRM-sent mail).
- **The review in `review.md` overrides this spec where they differ.** In particular:
  - The ADR is 0038 (0037 exists).
  - The thin P1 polls `history.list`. Pub/Sub push comes later.
  - Key mail per mailbox on Gmail ids, and dedupe on the inbound RFC Message-ID.
  - The composer is a create sheet (`?create=email`, ⌥⇧E).
  - The `openWorldHint` → risky change ships in P0.
  - Reuse `Connections` with a per-entry OAuth override instead of a new `MailAccounts` service.

Research and sources: `research.md`. Design review: `review.md`.

## Gmail integration design: Google's Gmail MCP server or a direct Gmail API OAuth app

### 1. Direct answer

**Recommendation: a hybrid.** The CRM uses the Gmail REST API directly, through its own Google OAuth client, for every send and every sync. The agent reaches mail only through new `crm__*` email tools on our gateway (`apps/api/src/services/crm-tools.ts`). Do not add Google's Gmail MCP server as a catalog entry for this work. You can add it later as an optional extra for reading the inbox in chat, but it is not part of the HubSpot-parity path.

#### Comparison

| Area | Google Gmail MCP server (`gmailmcp.googleapis.com/mcp/v1`) | Direct Gmail REST API with our OAuth client |
|---|---|---|
| Send | Yes: `send_message`, `reply`, `forward` | Yes: `messages.send` with raw MIME |
| From display name, `Reply-To`, `List-Unsubscribe`, custom headers | **No.** There is no raw MIME, and `Name <email>` is not accepted. | Yes, because we build the MIME. |
| Threading | Implicit only (`replyToMessageId` / `replyThreadId`). We cannot set `In-Reply-To` or `References`. | Full control: `threadId`, `In-Reply-To` and `References`. Our own Message-ID gives cross-mailbox dedupe. |
| Open and click tracking | Possible in `htmlBody`. Images that are not `cid:` are **removed**, so the tracking pixel is stripped. | Yes: a pixel plus rewritten links. |
| Background sync and auto-logging | **No.** There is no `users.watch`, no Pub/Sub and no `history.list`. The only option is polling `search_threads` (50 per page). | `users.watch` with Pub/Sub, plus incremental `history.list`. This is the HubSpot model. |
| Scheduled sends and sequences (no person present) | **They stall.** Sends to external addresses return `input_required` (form elicitation) unless the user or an admin has pre-approved them. Workspace admins can also set this to Block. | They run as server jobs with the stored token. |
| Attachments | Send up to 25 MB. No download tool (only through `RAW`). | Full support: `attachments.get`, and sends up to Gmail's 25 MB limit. |
| Verification and CASA | **Same restricted scopes** (`gmail.readonly`, `gmail.compose`, `gmail.modify`). The client must also be flagged "AI-powered agent", and Google says to use a separate client for non-agent features. It cannot be narrower than `gmail.send` for send-only. | Same rules, but we choose the scopes. `gmail.send` alone is only *sensitive* (no CASA). |
| Who holds the tokens | **We do.** There is no DCR or CIMD, so `oauth.ts` cannot discover it. We must register a client, keep a secret and store the refresh tokens. That is the same work as the direct path. | We do: sealed in our DB, as in ADR 0013. |
| Fit with ADR 0013 catalog | **Poor.** The catalog says "nothing is per app" and "OAuth is discovered". Gmail MCP needs a per-app client id and secret, which breaks that model. | Not a catalog app. It is a first-party feature, like Research. |
| Agent ergonomics | 30 ready tools with annotations. Google adds its own approvals, DLP, audit logs and agent attribution. | We write about 6 tools. They act on CRM concepts (contact, deal, the record's thread), not on raw Gmail ids, so they are better for the agent. |
| Reliability and quotas | Stateless MCP. Quotas are not documented and probably follow the Gmail API. Approval prompts can fail a call at any time. | Documented quotas: 6,000 units per user per minute, 100 units per send, 2 per `history.list`. Retries and backoff are ours. |
| Release stage | GA, but some tool pages still show "Developer Preview". Spec features are new (MCP 2026-07-28 stateless and MRTR, elicitation). | Stable for 10+ years. |

#### What the MCP server gives you

- No Gmail tool code.
- Google-side admin controls: user-review policies, DLP, audit logs and agent attribution. These help when a large Workspace customer's security team wants Google to enforce the controls.
- Human-in-the-loop for external sends, enforced by Google.

Each of these benefits works against HubSpot parity. Parity needs push sync, server-side scheduled and sequence sends, tracking and header control. The MCP server cannot do these, and its approval gate is designed to stop unattended sends.

#### Why the hybrid fits this codebase

- **Gateway and `crm__` tools:** AGENTS.md says "Everything the agent does in the CRM is an MCP tool on our gateway … Add new CRM capabilities there." Sending a CRM email as a member is a CRM capability. It has CRM side effects: an activity, a tracking token, a `last_activity_at` bump, and possibly a sequence step. One API path (`Mail.send`) serves the composer, the agent, scheduled sends, sequences and workflows (`crm.email` in `.scratch/workflows/spec.md:737`).
- **Agentic-first:** the API only moves and stores mail, and does deterministic lookups. The agent decides what a message means: unknown senders, new contacts, signature facts, follow-up tasks and Jev memory. This keeps the rule "the API reports that something happened, the agent decides what it means".
- **Activity table:** `activity.email_thread_id` is unique per workspace (`contract.prisma:364`), but Gmail thread ids exist per mailbox. Only the REST path gives us `Message-ID`, `In-Reply-To` and `References`, so only the REST path can give a cross-mailbox conversation key (section 3.2).
- **Research queue:** a `mail-sync` BullMQ queue can use the same shape as `research-bullmq.ts`: Bun `RedisClient` through `createBunRedisClient`, `jobId` dedupe and the slot pattern. That queue needs `history.list`, and only REST has it.
- **ADR 0024 changes:** "mail history comes from the agent reading connected apps through the gateway" changes to "the API syncs mail, and the agent judges it". This needs a new ADR that supersedes that part of 0024.

### 2. HubSpot parity matrix

Scopes: **S** = `gmail.send` (sensitive), **R** = `gmail.readonly` (restricted, CASA). Every grant also includes `openid email` (non-sensitive) to identify the mailbox.

| HubSpot capability | How we build it | Phase | Scope |
|---|---|---|---|
| Connect inbox per user, disconnect, reconnect | "Connect Gmail" in Settings → Connections (first-party card). Separate Google OAuth client, `access_type=offline`, `include_granted_scopes=true`, granular-consent check of the token's `scope`. On `invalid_grant`, set the status to `needs_reconnect`. | P1 | S (+R) |
| Send as the user from a record (one-to-one) | Composer in the record sheet. `POST /api/mail/send` → `Mail.send` builds MIME (`From: "Name" <addr>`) → `messages.send`. The email row and the activity are written in one transaction, which returns the txid. | P1 | S |
| Reply in the thread | `threadId` plus `In-Reply-To`/`References` from the stored parent. Reply action on the email activity. | P1 | S (+R to read the parent from Gmail) |
| Attachments (20 MB out) | Upload to `@crm/core/storage` (private prefix). Attach to MIME at send time. Enforce a 20 MB limit. | P2 | S |
| Log CRM-sent mail | Done in `Mail.send` (no read scope needed) | P1 | S |
| Log replies on logged threads | Sync worker: `history.list` → a message whose `In-Reply-To`/`References` hits a known `email_message` → log it | P1 | R |
| Log all mail with known contacts (default rule) | Sync worker: exact address match to `contact.email` (deterministic join) | P1 | R |
| Create contacts from logged mail | Worker sends `email.unknown_sender` to the agent. The agent decides (ADR 0032, one contact per person). | P2 | R |
| Company and deal association (primary company + 5 open deals) | Rule in `@crm/core/email` (`associationsFor`), with a workspace setting | P1 (default) / P2 (setting) | — |
| Never-log list (personal + workspace, `*@domain`) | `email_never_log` table and a pure `isNeverLogged` in `@crm/core/email`. The worker and `Mail.send` check it. Seed it with the workspace's own domain. | P1 | — |
| Visibility of logged mail | Bodies are not in the Electric `activity` shape. They are served by `GET /api/mail/messages/:id` with a visibility check (section 3.8). | P1 | — |
| Open tracking | 1×1 pixel `GET /t/o/<token>.gif`. Inferred open on click or reply. Filters for bots and image proxies. | P2 | — |
| Click tracking | Link rewrite `GET /t/c/<token>/<n>` → 302 to the URL stored at send time only (no open redirect). Hyperlinks only. | P2 | — |
| Tracking notifications | `email_event` rows reach the client through an Electric shape, and a toast or desktop notification shows them. No Chrome extension. | P2 | — |
| Scheduled send (up to 6 months, cancel) | `outbound_email.status='scheduled'` plus a BullMQ delayed job `send:<id>`. Cancel = delete the job, then set `cancelled`. The UI reads the status through Electric and never polls the queue. | P2 | S |
| Send limits (rolling 24h) | Redis sliding counter per mailbox. Free Gmail ≈ 350–500, Workspace 2,000 (we cap at 1,000, as HubSpot does). Block with a typed error. | P1 | — |
| Templates and personalisation tokens | `email_template` table (workspace). Tokens resolve against contact, company, deal and sender in `@crm/core/email/render` (pure and tested). Placeholder tokens block send until they are filled. | P2 | — |
| Snippets (`#shortcut`) | `email_snippet` table. Composer autocomplete (the same pattern as the emoji picker). | P3 | — |
| Agent drafts ("AI draft reply") | `crm__draft_email` writes a CRM draft (not a Gmail draft, so no `gmail.compose`). The composer opens it. | P1 | — |
| Agent sends | `crm__send_email` / `crm__reply_email` through `Mail.send`. Approval depends on the permission mode. | P1 | S |
| Sequences (email steps, task steps, business days, send window, unenroll on reply, meeting or bounce) | `sequence`, `sequence_step` and `sequence_enrollment` tables. A BullMQ `sequence-tick` job. The sync worker emits `email.received` and `email.bounced`, and unenroll is a deterministic rule. `List-Unsubscribe` header. 3/min throttle on bulk enroll. Needs the workflows engine. | P3 | S + R |
| Historical import (date range, existing contacts) | One-off `mail-backfill` job: `messages.list q="after:… (from:a OR to:a …)"` per contact batch | P2 | R |
| Inbox automation (signature parsing, follow-up tasks) | The agent, on `email.received` events. Facts go through `factOutcome` (ADR 0025/0029). Tasks are proposed, not created silently. | P3 | R |
| Sent emails reach memory (Jev) | API event `email.sent` → agent memory hook runs Jev on the send (ADR 0021: Jev alone decides) | P2 | — |
| Body redaction (workspace setting) | `workspace_setting.email_bodies='redacted'`. The worker stores headers and subject only. | P2 | — |
| Calendar sync and meetings | Out of scope here. Same pattern later (`calendar.readonly`, `events.watch`). | P3+ | Calendar scopes |
| Chrome extension and Workspace add-on | **Not planned.** The desktop app is our surface. Revisit when needed. | — | — |
| Workflows `crm.email`, `email.received`/`email.sent` events | Add to the event catalog in `.scratch/workflows/spec.md:177-188`. `crm.email` calls `Mail.send`. | P3 | S |

### 3. Architecture

#### 3.1 Token storage: use the `connection` table, not better-auth `account`

Do **not** add Gmail scopes to better-auth's Google provider (`packages/core/src/auth/server.ts:252`). These are the reasons:

- `account.accessToken` and `account.refreshToken` are plaintext (no `encryptOAuthTokens`).
- The sign-in client would become the restricted app. Every sign-in change (redirect URIs, desktop loopback in `desktop-handoff`) would then trigger re-verification.
- `account` belongs to the user, not to the workspace.
- `linkSocial` with extra scopes has not been tested with the desktop RFC 8252 handoff.

Do this instead:

- **A new Google Cloud project, "CRM Mail".** It has its own Web OAuth client and its own consent screen. Sign-in stays on the existing basic-scope client and is never part of the CASA review.
- **New config:** `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET` (`Config.Redacted`), `GMAIL_PUBSUB_TOPIC`, and `GMAIL_PUSH_AUDIENCE`, read in `apps/api/src/config.ts`. They are injected into a new server-only package. Never read env vars in `packages/*`.
- **New package `packages/mail` (`@crm/mail`, server-only):**
  - `./google-oauth`: an authorization-code URL with PKCE and `state`, code exchange, refresh, revoke, and a granted-scope parse.
  - `./gmail`: a typed REST client with Schema decoding for `messages.send/get/list`, `history.list`, `watch`, `stop` and `attachments.get`.
  - `./mime`: an RFC 5322 builder and parser.
  - `./testing`: `createMemoryGmail`, an in-memory mailbox with a history log and an injected clock.
  - It follows `@crm/memory` and `@crm/memory/testing`. Give it a `check-types` script.
- **Storage.** The `connection` row `(workspaceId, userId, integration='gmail')` stays, so the Connections page and ADR 0013 per-workspace ownership still apply. A new `mailbox` row holds the mailbox state. One Google mailbox has one watch per project, so the mailbox is keyed by the Google account, not by the workspace:

```prisma
model Mailbox {            // contract.prisma
  id              String   @id                       // createId(ID_PREFIXES.mailbox) → "mbx_"
  userId          String   @map("user_id")
  provider        String   @default("gmail")
  googleSub       String   @map("google_sub")
  address         String                              // primary address; aliases in sendAs later
  credentials     String                              // sealed, same Cipher as Connections.ts:519
  grantedScopes   String[] @map("granted_scopes")
  historyId       String?  @map("history_id")
  watchExpiresAt  DateTime? @map("watch_expires_at")
  status          String   @default("active")        // active | needs_reconnect | paused
  lastSyncedAt    DateTime? @map("last_synced_at")
  createdAt       DateTime @default(now()) @map("created_at")
  updatedAt       DateTime @default(now()) @onUpdate(now()) @map("updated_at")
  @@unique([provider, googleSub])
  @@map("mailbox")
}
// connection gets an optional mailboxId (FK) for integration = 'gmail'.
```

- **Sealing.** Reuse `secretCipher`, `seal` and `open` from `Connections.ts:270-278`. Move them to a shared helper in `apps/api` so `Mail` and `Connections` share them.
- **Proactive refresh.** `MailTokens.access(mailboxId)` caches the access token in KV (`crm:mail:token:<mailboxId>`) with a TTL of the token's expiry minus 60 s. On `invalid_grant`, it sets the status to `needs_reconnect`, and the UI shows a reconnect banner.
- **Re-consent.** Reuse the stored refresh token. Send `prompt=consent` only when there is none. This keeps us under the limit of 100 tokens per account per client.
- **The Electric shape `mailboxSync`** syncs `id, address, status, grantedScopes, lastSyncedAt` only. It never syncs `credentials`. This is the same rule as `connectionsSync` (`sync-proxy.ts:151-160`).

#### 3.2 Schema changes (Prisma 8, `packages/core/src/prisma/contract.prisma`)

Load the `prisma-8` skill first. Commit `contract.json`, `contract.d.ts` and `migrations/`. Never reset the database.

```prisma
model EmailMessage {          // one row per RFC 822 message per workspace
  id            String   @id                         // "eml_"
  workspaceId   String   @map("workspace_id")
  messageId     String   @map("message_id")          // RFC 822 Message-ID, normalised
  conversationKey String @map("conversation_key")    // root Message-ID (first of References, else own)
  direction     String                                // inbound | outbound
  fromAddress   String   @map("from_address")
  toAddresses   String[] @map("to_addresses")
  ccAddresses   String[] @map("cc_addresses")
  subject       String
  snippet       String?
  sentAt        DateTime @map("sent_at")
  ownerUserId   String?  @map("owner_user_id")       // attribution (HubSpot rules)
  activityId    String?  @map("activity_id")
  bodyKey       String?  @map("body_key")            // storage key; null when redacted
  hasAttachments Boolean @default(false) @map("has_attachments")
  @@unique([workspaceId, messageId])
  @@index([workspaceId, conversationKey])
  @@map("email_message")
}
model MailboxMessage {        // where a message sits in each member's Gmail
  mailboxId     String @map("mailbox_id")
  gmailMessageId String @map("gmail_message_id")
  gmailThreadId String @map("gmail_thread_id")
  emailMessageId String @map("email_message_id")
  @@id([mailboxId, gmailMessageId])
  @@map("mailbox_message")
}
model OutboundEmail { /* "out_": status draft|scheduled|sending|sent|failed|cancelled,
  scheduledFor, mailboxId, createdById, recordKind/recordId, html, text, attachments json,
  trackOpens, trackClicks, sequenceEnrollmentId?, emailMessageId?, error */ }
model EmailTrack   { /* token (random, not a record id) PK, emailMessageId, kind open|click, linkIndex, url */ }
model EmailEvent   { /* "eev_": emailMessageId, kind open|click|reply|bounce, at, inferred bool, userAgentClass */ }
model EmailNeverLog { /* workspaceId, userId? (null = workspace list), pattern, @@unique([workspaceId, userId, pattern]) */ }
model EmailTemplate { /* P2 */ }
// P3: Sequence, SequenceStep, SequenceEnrollment, EmailSnippet
```

- **Activity unique key.** Today `@@unique([workspaceId, emailThreadId])` (`:364`) holds a Gmail thread id. Do not drop the column. Change its meaning to `conversationKey` in a migration that copies the old values. Old agent-logged rows keep their Gmail ids, which cannot collide with the `<…@…>` form. Then two members on the same conversation share one activity.
- **`activity.meta.messages` becomes a derived summary.** The truth is in `email_message`.
- **Logging still moves `last_activity_at` forward** through `record-store.ts`.
- **Add `ID_PREFIXES`** for `mailbox`, `email_message`, `outbound_email`, `email_event` and `email_template`. Use `createId` (ADR 0016).
- **Shared rules** go in a new client-safe subpath, `@crm/core/email`: `normaliseMessageId`, `conversationKey`, `isNeverLogged`, `attributeOwner`, `associationsFor`, `renderTemplate`, `sendLimitFor`, and `classifyOpen` (bot or proxy). All of these are pure, and all are tested with `bun:test`.

#### 3.3 API services (Effect, `apps/api/src/services`)

Read `node_modules/effect/AGENTS.md` first.

- **`MailAccounts.ts`.** `connectStart` (state in KV `mail:pending:<state>`, 10 minutes, the same as `connections:pending`), `callback`, `disconnect` (calls `users.stop`, revokes the token, deletes `mailbox` when no workspace connection is left) and `status`. Routes: `/api/mail/connect`, `/api/mail/callback`.
  - **Desktop.** Run the consent in the system browser. The callback tells the browser to return to the app, as `Connections` already does for a signed-out browser.
- **`Mail.ts`.** This is the only writer of mail:
  - `send(input)` checks these in order:
    1. Membership.
    2. The mailbox has S.
    3. The never-log list (send, but do not log).
    4. The rolling send limit.
  - It then renders the template, adds tracking (P2), builds the MIME, sets our own `Message-ID: <out_…@mail.<app-domain>>` and calls `messages.send`.
  - In **one transaction** it writes `email_message`, the `activity` upsert (through Intel's `upsertActivity`, `Intel.ts:497`) and the `outbound_email` update, then returns the `txid`. The web collection awaits it.
  - `schedule` and `cancel` (P2). `reply(parentEmailMessageId, …)`.
  - Typed failures: `MailboxNeedsReconnect`, `SendLimitReached`, `ScopeMissing`, `RecipientNeverLogged` (information only) and `GmailRejected`.
- **`MailSync.ts` and `mail-sync-bullmq.ts`** (modelled on `research-bullmq.ts`). Queue `mail-sync`, `jobId: mail:<mailboxId>` (BullMQ dedupe gives a debounce).
  - **Push.** `POST /api/mail/push` checks the Pub/Sub OIDC JWT (audience `GMAIL_PUSH_AUDIENCE`, the push service-account email). It decodes `{emailAddress, historyId}` with `Schema`, enqueues and answers 200 at once.
  - **Worker.** It runs `history.list(startHistoryId, historyTypes=[messageAdded])`, then `messages.get(format=metadata)` for headers (20 units). For each message:
    1. Compute the conversation key.
    2. Drop the message when the never-log list matches every external party.
    3. When a party matches a contact by exact address, or the message replies to a known message: fetch `format=full`, store the body in storage (`mail/<workspaceId>/<eml>`, private), upsert `email_message`, `mailbox_message` and `activity`.
    4. Otherwise emit `email.received{unknown}` to the agent (P2).
    5. Advance `historyId` only after the batch commits.
  - **History 404.** Do a bounded resync of the last 7 days through `messages.list`.
  - **Watch renewal and fallback.** A repeating sweep on `Schedule.spaced` (as in `Research.ts:295-345`) renews `watch` every 24 h. It also runs a 10-minute fallback `history.list` for mailboxes with no push in 30 minutes (Google says push can be lost).
  - **Local dev.** There is no public push URL, so the fallback poll runs every 60 s when `GMAIL_PUBSUB_TOPIC` is unset.
  - **Concurrency.** Use global concurrency with `setGlobalConcurrency`. Use per-mailbox serialisation through `jobId` dedupe instead of per-workspace slots.
- **A workspace with several members connected:** each mailbox logs into each workspace where its user has a `connection`. Dedupe happens on `(workspaceId, messageId)`.
- **`MailTracking.ts`.** Public, unauthenticated routes `/t/o/:token.gif` and `/t/c/:token/:n`. Put them on a separate tracking host if we can (open question 8).
  - Click redirects go only to the URL stored in `email_track`.
  - An open counts only after a grace period (for example, more than 30 s after send).
  - Mark the Google image proxy and Apple MPP prefetch as `userAgentClass`, and mark recipient count > 1 as "someone".
  - The existing `Tracking.ts` (website visits) can share the rate limits.
  - Consent: a workspace setting, off by default, with a per-email toggle.
- **`MailBackfill`** (P2). This is a one-off job per mailbox with a date range, existing contacts only, in batches of 20 addresses per `q`.

#### 3.4 Agent tools (`crm-tools.ts` / a new `mail-tools.ts` composed like `intelTools`)

| Tool | readOnly | destructive | Notes |
|---|---|---|---|
| `crm__search_email` | true | false | Searches logged `email_message` rows for a record or a query, in the caller's visibility. |
| `crm__get_email_thread` | true | false | Gets bodies by conversation key, with the visibility check. |
| `crm__draft_email` | false | false | Writes an `outbound_email` draft that the composer opens. Kind is "change". |
| `crm__send_email` | false | false, **openWorld: true** | Sends now. |
| `crm__reply_email` | false | false, openWorld: true | Replies in the thread. |
| `crm__schedule_email` | false | false, openWorld: true | Schedules a send. |
| `crm__cancel_scheduled_email` | false | true | Cancels a scheduled send. |

- **Fix needed in `@crm/core/chat` `callKind` (`packages/core/src/chat/index.ts:328`):**
  - With honest hints, `readOnly:false, destructive:false` sorts as "change". **Auto would then send external mail without asking.** Sending is irreversible and leaves the system, and Google's own `send_message` marks it `openWorldHint: true`.
  - Add `openWorldHint` to `CallHints`. Treat `readOnly !== true && openWorld === true` as `"risky"`.
  - Result: Manual asks, Auto asks, Bypass runs it flagged, and Plan refuses it.
  - Write an ADR addendum to ADR 0019/0033. Add tests in `packages/core/src/chat`.
- **Tool descriptions.** Each tool names its parameters in terms of records ("contactId or to"), not Gmail ids. The agent never sees tokens.
- **Skill.** `apps/agent/agent/skills/sync-email-calendar.md` changes. Mail history now arrives by itself. The skill keeps calendar and other mail apps (Superhuman, custom).

#### 3.5 Memory (Jev)

- `turn-memory.ts` `isSendEmailTool` (`:25-33`) already matches `crm__send_email` and `crm__reply_email`, so in-chat agent sends reach Jev at once. Add `schedule_email` explicitly, or replace the name heuristic with a result flag.
- **Sends outside a chat** (composer, scheduled, sequences, workflows) do not reach Jev today. Add the following:
  - `Mail.send` emits an `email.sent` event.
  - The API calls an agent endpoint, `POST /api/agent/...`, using the `AGENT_PROXY_SECRET` pattern. The endpoint runs the existing memory-provider judgment with `Candidate.what: "sent_email"` (`packages/memory/src/jev.ts:47`).
  - Jev alone decides (ADR 0021). Keep the member's words.
- **Inbound mail never becomes memory without Jev.** Inbound memory is an open question (Q6).

#### 3.6 UI surfaces (`apps/web`)

- **Settings → Connections** (`settings/connections.lazy.tsx`): a first-party "Gmail" card shows Connect, address, status, scopes granted, "needs reconnect", Disconnect, the personal never-log list and the default tracking toggles.
- **Workspace settings → Email (new, `lib/settings.ts`):**
  - logging rule (replies only, known contacts or create contacts);
  - association rule;
  - workspace never-log list;
  - body visibility;
  - tracking consent;
  - templates (P2).
- **Composer in the record sheet.** A new "Email" action in `RecordHeader`, and Reply on email activities in `activity-feed.tsx`.
  - The composer is a sheet with state in the URL: `?compose=<draftId>`, through nuqs. Do not put pending state in the URL.
  - Build it with TanStack Form, with `onDynamic` validators from `@crm/core/email`.
  - Submit through `useMutation` with `mutationOptions` in `src/lib/mail.ts`, and use `<Button loading>`.
  - ⌘Enter sends, through `onSubmit`. A `HotkeyTooltip` names the shortcut.
  - The composer holds the user's focus action, so it gets the border beam.
  - Load it with `preloadable()`, and preload it on hover of "Email".
  - No `useEffect`.
- **Activity feed.** Email rows show direction, open and click badges (P2) and a "Scheduled" state. Bodies load on expand through `queryOptions` (not synced).
- **⌘K.** Add a "Send email to …" action on contact results. Email search comes later.

#### 3.7 Rules for limits and reliability

- **Send limit.** A Redis sorted set per mailbox (`crm:mail:sent:<mailboxId>`) with a 24 h window and a TTL of 25 h. The limit comes from `sendLimitFor(accountKind)`. We detect a Workspace account by `hd` in the id token.
- **Quota.** `history.list` costs 2 units and `messages.get` metadata costs 20, which is well under 6,000 units per user per minute. On HTTP 429 or a 403 `rateLimitExceeded`, use BullMQ backoff.
- **Idempotent send.** `outbound_email.id` is the BullMQ `jobId`. Status moves `sending` → `sent` atomically. When a crash after a Gmail accept leaves a row in `sending`, do not send again blindly. Search the Sent folder by our `Message-ID` (rfc822msgid search, needs R) before a retry.

#### 3.8 Privacy in shared workspaces

- `activitiesSync` sends every column to every member (`sync-proxy.ts:146-148`). Keep activity rows to metadata: subject, participants, snippet (open question Q4), counts and `conversationKey`. Put bodies in storage, served by `GET /api/mail/messages/:id`.
- **Visibility levels** (HubSpot "CRM emails" permission): `all` (HubSpot default), `participants` (only members who are on the email) or `redacted` (no body stored). The check runs in `Mail`, in the API, never in the client.
- **The agent may read bodies** (an internal tool, per the user's decision). Agent tools still go through the visibility check for the caller of the `crm1.` token.
- **Never-log** applies at sync and send time, and it is not retroactive (HubSpot does the same). "Remove from CRM" on an email deletes `email_message`, the body and the activity link.
- **Disconnect** stops new mail. Logged mail stays (HubSpot does the same). "Disconnect and delete my synced mail" is an option, because CASA asks for user-initiated deletion.
- **Limited Use statement** on the website and in Settings. The LLM provider for agent turns on mail must have zero data retention: the AI Gateway with ZDR providers (see the memory note "agent model must have vision").

### 4. Google verification plan and order of work

1. **Now, at no cost:**
   - Create the "CRM Mail" Google Cloud project, separate from the sign-in client.
   - Enable the Gmail API and Pub/Sub. Create the topic, grant `gmail-api-push@system.gserviceaccount.com` the publisher role, and create a push subscription with OIDC auth to `/api/mail/push`.
   - Use a separate dev project for local work. It is not subject to verification.
2. **Internal-first:**
   - If only our own Google Workspace domain will connect (the memory notes call this "an internal, single-tenant tool"), set the consent screen to **Internal**. Then no verification and no CASA apply, and refresh tokens do not have the 7-day expiry.
   - If one deployment must also serve other domains, keep **External in production status, unverified**. This allows up to 100 users in total, after an "unverified app" screen. Ask pilot customers' admins to mark the client **trusted** in their Admin console. **Do not use Testing status** for real use: 7-day refresh tokens break sync.
3. **Ship P1 with `gmail.send` + `gmail.readonly` behind the internal setup.**
   - Code so that a grant without R still works. It becomes send plus logging of CRM-sent mail only, because granular consent can drop scopes.
4. **Before external GA:**
   - Privacy policy with a Google user data section, the Limited Use statement, a domain verified in Search Console, per-scope justifications, and a demo video of connect, send, auto-log and disconnect-delete.
   - Submit for **sensitive** (S) and **restricted** (R) verification together. Adding scopes later triggers re-verification.
5. **CASA** (annual, about $540–$4,500, AL1/Tier 2 to start):
   - Prepare ASVS evidence early: encryption at rest (sealed tokens, private storage bucket), deletion on request, access logs, dependency scanning and the prompt-injection position (agent approvals plus Model Armor or an equivalent).
   - Book an authorized assessor when Google's Trust & Safety team asks.
6. **Fallback if CASA is not wanted:** ship a send-only product (S only). This gives CRM-sent mail, tracking, scheduled sends and sequences without reply-stop. Reply logging then needs the BCC address (an inbound mail provider, not Gmail). This is open question Q1.

### 5. Phased issue list (`.scratch/gmail/`, vertical slices)

**P0: foundations**

1. ADR 0037: "Mail is a first-party sync behind the API, not a gateway app". It supersedes the ADR 0024 mail line, records the MCP decision, and adds the `openWorldHint` change to ADR 0019.
2. `@crm/mail` package: Google OAuth (PKCE, offline, granted-scope parse), Gmail REST client with Schema decoding, MIME builder and parser, `createMemoryGmail`. Tests only.
3. `@crm/core/email`: `normaliseMessageId`, `conversationKey`, `isNeverLogged`, `attributeOwner`, `associationsFor` and `sendLimitFor`, with tests.
4. `callKind` change for `openWorldHint`, with tests in `packages/core/src/chat`.

**P1: MVP (internal)**

5. Migration: `mailbox`, `email_message`, `mailbox_message`, `outbound_email`, `email_never_log`, `connection.mailbox_id`, and the reinterpretation of `activity.email_thread_id` → conversation key. `ID_PREFIXES`.
6. Connect Gmail: `MailAccounts` routes, the Settings card, and a `mailboxSync` shape (no credentials). Proactive refresh, the `needs_reconnect` banner and disconnect (stop, revoke).
7. Send from a record: the `Mail.send` service, the composer sheet (`?compose=`), and the txid-awaited optimistic activity.
8. Reply in the thread from an email activity (`In-Reply-To`/`References`, `threadId`).
9. Send limits (Redis rolling counter) and the `SendLimitReached` UI.
10. Sync worker: push endpoint (OIDC check), `mail-sync` queue, `history.list` loop, watch renewal sweep, fallback poll, 404 resync. Logging of known contacts and reply logging. Test with the memory Gmail.
11. Never-log lists (personal and workspace) in settings, applied at sync and send.
12. Body storage and the visibility check (`GET /api/mail/messages/:id`). The activity shape carries no bodies.
13. Agent tools: `crm__search_email`, `crm__get_email_thread`, `crm__draft_email`, `crm__send_email`, `crm__reply_email`. Update the turn-memory heuristic and the sync skill.

**P2**

14. Open and click tracking: endpoints, link rewriting, bot and proxy classification, inferred opens, `email_event` shape, feed badges and notifications. Consent setting.
15. Scheduled send: delayed jobs, cancel, an Electric status, and send-time checks (mailbox connected, limit).
16. `email.sent` → agent Jev hook for sends outside a chat.
17. Unknown senders → `email.received` agent event → the agent decides on a new contact (ADR 0032).
18. Templates with tokens and placeholders. Composer insert.
19. Attachments (upload to storage, attach to MIME, 20 MB).
20. Historical backfill job with a date range.
21. Workspace settings for association rules and body redaction.
22. External verification package (policy, video, justifications), then CASA.

**P3**

23. Workflows: `email.received`/`email.sent` events and the `crm.email` action.
24. Sequences: tables, enroll and unenroll rules, business-day timing, send window, `List-Unsubscribe`, bounce detection, task steps.
25. Inbox automation through the agent (signature facts through `factOutcome`, proposed follow-up tasks).
26. Snippets. Send-as aliases (`gmail.settings.basic`, restricted). Calendar sync (separate plan).
27. Optional: Google Gmail MCP as an "Ask your inbox" catalog extra. This needs per-app OAuth config in `oauth.ts` (`clientId` and `clientSecret`, plus `token_endpoint_auth_method` instead of a hardcoded `"none"`), an agent-flagged client, and its own verification.

### 6. Open questions for the product owner

1. **Who connects?** Only our own Google Workspace users (an Internal app: no verification, no CASA, ever), or customers' mailboxes (External: restricted verification plus annual CASA)? This answer decides the cost.
2. **Read scope at all?** Do we accept CASA for auto-logging and reply detection (`gmail.readonly`)? Or do we ship send-only first (`gmail.send`, no CASA) with logging of CRM-sent mail only?
3. **Default logging rule:** HubSpot's default ("all mail with known contacts") or the safer "replies only"? Is "create contacts from unknown senders" on or off by default?
4. **Visibility default:** all members see bodies (HubSpot default), only participants, or redacted? Can the snippet appear in the synced activity row?
5. **Several workspaces:** when a member is in two workspaces, does one mailbox log into both, or only into the one where they connected it?
6. **Inbound mail and memory:** may Jev judge inbound mail (customer words) for memory, or only the member's sent mail (today's rule)?
7. **Tracking:** on by default? Are EU and consent rules a workspace setting or a per-recipient legal basis?
8. **Tracking domain:** use a subdomain we control (for example `t.<app-domain>`), or allow a CNAME per workspace?
9. **Agent sends:** confirm that Auto mode asks before every external email (the `openWorldHint` change). Should Bypass be allowed to send mail at all?
10. **Sequences:** in scope for this project, or after the workflows engine ships? Which seat or plan limits (HubSpot: 500 or 1,000 a day)?
11. **Scheduled sends** are held on our server, as in HubSpot, and do not show in Gmail. Is that acceptable?
12. **Chrome extension or Gmail add-on parity** (compose-time logging in the Gmail UI): out of scope?
13. **Superseding ADR 0024:** may the API sync mail itself, with the agent judging the results? This changes the decision that "the agent reads connected apps through the gateway".

Key files:
- /Users/lewiscarhart/crm/packages/core/src/chat/index.ts
- /Users/lewiscarhart/crm/packages/core/src/prisma/contract.prisma
- /Users/lewiscarhart/crm/apps/api/src/services/crm-tools.ts
- /Users/lewiscarhart/crm/apps/api/src/services/Connections.ts
- /Users/lewiscarhart/crm/apps/api/src/services/Intel.ts
- /Users/lewiscarhart/crm/apps/api/src/services/research-bullmq.ts
- /Users/lewiscarhart/crm/apps/api/src/http/sync-proxy.ts
- /Users/lewiscarhart/crm/apps/agent/agent/lib/turn-memory.ts
- /Users/lewiscarhart/crm/packages/integrations/src/oauth.ts
- /Users/lewiscarhart/crm/packages/core/src/auth/server.ts
- /Users/lewiscarhart/crm/docs/adr/0013-connections-through-an-mcp-gateway.md
- /Users/lewiscarhart/crm/docs/adr/0024-fields-money-views-intel-tracking.md