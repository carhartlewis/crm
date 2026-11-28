# Gmail integration design review

**Overall verdict:** Calling the Gmail REST API directly is the right choice over Google's Gmail MCP server. Google's MCP server has no watch or history sync, strips non-`cid:` images, blocks unattended sends behind approval prompts, and sets every header itself. The design's main problems are internal. The ADR number is already taken, the transaction claim is wrong, the conversation-key migration does not work, the design depends on our own Message-ID surviving the send, and the activity privacy model does not hold together.

## Wrong claims

1. **The ADR number is taken.** ADR 0037 already exists: `docs/adr/0037-synced-memory-graph.md`, untracked and listed in `docs/adr/README.md:43`. The new ADR must be 0038.
2. **"One transaction: `email_message` + Intel `upsertActivity` + `outbound_email`" cannot work as written.** `upsertActivity` (`Intel.ts:497-531`) runs inside its own `write()` → `transact` → `transactWithTxid`, and calls `Effect.orDie` on errors. It cannot join a transaction that `Mail` owns. Split out a tx-level helper (`linkedRecords` + `activityBy` + insert/update + `touchAll`) that takes an `IntelTx`.
3. **"Our own `Message-ID: <out_…@mail.domain>` gives cross-mailbox dedupe" is unverified.** Gmail `messages.send` is widely reported to replace a client-supplied Message-ID. With `gmail.send` only, the send response gives just `id`/`threadId`, so the real header cannot be read back. The S-only mode and the "search Sent by rfc822msgid" recovery both depend on this. Verify it with a live send before building the key on it.
4. **The activity key migration ("change its meaning to conversationKey, copying old values") does nothing.** Old agent-logged rows keep Gmail thread ids. When sync later logs the same thread under a Message-ID key, it creates a second activity. `crm__log_email` (`intel-tools.ts:324-390`) and the skill `sync-email-calendar.md` also keep writing Gmail thread ids, so duplicates continue. Retire `crm__log_email` for Gmail, or make it resolve to the conversation key.
5. **Pub/Sub OIDC is described wrongly.** The design says "audience = `GMAIL_PUSH_AUDIENCE`, the push service-account email". These are two separate checks:
   - The audience (`aud`) is a value you configure on the push subscription, usually the endpoint URL.
   - The service account must be checked separately, in the `email` claim, with `email_verified` true.
6. **Mailbox ownership is inconsistent.** `@@unique([provider, googleSub])` plus a single `userId` breaks when two CRM users connect the same Google account. Examples are a shared sales@ mailbox, or one person who has two CRM logins. Pick one: reject it, or give the mailbox one owner and allow many connections.
7. **One send can reach Jev twice.** `isSendEmailTool` (`turn-memory.ts:25-33`) does match `crm__send_email` and `crm__reply_email`. If the API's `email.sent` hook also fires for every `Mail.send`, a send made in chat is judged twice. Only out-of-chat sends should emit to Jev.
8. **"Visibility: participants" cannot hold while subject, participants and snippet sit in `activity`.** `activitiesSync` (`sync-proxy.ts:146-148`) sends every column to every member. Electric cannot filter by "is a participant" per user. The choice is either a column-limited activity shape plus a separate per-user shape, or "participants" covers bodies only, and the settings UI must say so.
9. **The verified claims hold:**
   - `callKind`: with `readOnly:false, destructive:false`, the result is "change", so Auto runs the send. It does not look at the tool name (`index.ts:328-336`).
   - The desktop connect flow resolves by `state` alone when the browser is signed out (`Connections.ts:144-150`).
   - The research queue uses `Schedule.spaced` and `setGlobalConcurrency`.
   - `WorkspaceSetting` exists.
10. **Smaller points:**
    - Google's docs do not clearly say there is "one watch per mailbox per project". Calling `watch` again renews it either way, so this is harmless but should not be stated as fact.
    - The research says HubSpot's 5-recent-open-deals option may no longer exist. The design treats it as current.

## Missing HubSpot capabilities

- **Choices at send time:** a per-email "Log" on/off toggle and an association picker (contacts, companies, deals). The design logs every CRM send automatically.
- **Reply associations:** a reply inherits the associations of the first email in the thread. A reply from a different address logs to the thread's contact and does not create a new one.
- **Attribution:** user, alias and contact-owner rules are listed (`attributeOwner`), but aliases need `sendAs.list`, which is not planned until P3.
- **Signatures:** the CRM builds the MIME, so Gmail does not add the user's signature. Reading signatures needs `users.settings.sendAs.list`, which `gmail.readonly` allows.
- **Inbound attachments:** HubSpot logs them to the record's Attachments section, with a 50 MB cap. The design keeps only `hasAttachments`.
- **CC contact creation:** CC recipients become contacts, BCC recipients do not. The rule is not specified.
- **Follow-up task on send, and best time to send** (from opens and the contact's time zone).
- **Sequence details:**
  - unenroll when anyone at the same company replies;
  - out-of-office detection, so an auto-reply does not unenroll;
  - bounce parsing from DSN messages (needs R);
  - unenroll when a meeting is booked;
  - pause the sequence until a task step is done.
- **Retention:** HubSpot purges fetched bodies after 14 days and metadata after 60 days. A purge policy also helps CASA data minimisation, and the design has none.
- **Shared and team inboxes:** HubSpot does not associate their mail automatically. The design has no rule for them.
- **Scheduled send without a connected inbox:** the send must fail and the UI must show it. Also: a scheduled email can only be cancelled by its scheduler or an admin, and cannot be edited.
- **Documents, meeting links and payment links:** the design does not mention them, even to put them out of scope.
- **Click tracking:** only hyperlinked text is tracked, not bare URLs, and plain-text emails get none. The design has the hyperlink rule but not the plain-text rule.

## Risky decisions

- **Prompt injection.** The agent reads inbound bodies and has `crm__send_email`. In Auto mode, an incoming email could make it send mail. The `openWorldHint` → risky change is necessary, and it must ship in P0, before the agent tools in P1 #13. Also add instructions that mark mail bodies as untrusted, and do Model Armor or equivalent work, which Google's Workspace data policy expects and CASA reviews.
- **Agentic-first conflict.** API-side sync and matching contradicts ADR 0024 and the user's memory note "Agentic-first: never in the API". Matching by exact address is deterministic and defensible, but the new ADR must state the line explicitly.
- **"Internal app" with real customer mailboxes.** An Internal consent screen only works if every connected mailbox is in the owning Workspace org. The repo is multi-workspace through better-auth organizations. If any customer workspace connects, the app is External and the 100-user lifetime cap applies.
- **Long-running infrastructure.** The design assumes long-running BullMQ workers, a Pub/Sub push endpoint and 60 s polling. Production deploys through Vercel projects, and `apps/api` has no `vercel.json`. Confirm the API runs as a long-lived process, as the research worker already assumes, before relying on it.
- **Scope of P1.** P1 adds four or more new tables plus an activity semantics change, sync, push, a never-log list, visibility, agent tools and a composer. It is too large to ship as one MVP.
- **Composer URL state.** `?compose=<draftId>` conflicts with AGENTS.md patterns:
  - Create sheets use `?create=<kind>`, are mounted in the shell and have a ⌥⇧ hotkey.
  - The record sheet stack is "only the top sheet shows".

  Mount the composer in `components/shell/create-sheets.tsx` and give it a free ⌥⇧ letter (E). Writing a draft row just to open the composer also contradicts the rule against temporary state.
- **Mailbox shape.** `mailboxSync` has no `workspace_id`, so it does not fit the `perWorkspace` and `?workspace=` shape convention. Filter it by user and still release it on sign-out.
- **Tracking.** Open and click tracking on the API origin mixes public, unauthenticated endpoints with the authenticated API, and it is a deliverability risk. Start with the separate tracking subdomain.
- **Pending recovery.** "Search Sent by Message-ID before retry" fails for S-only grants and may fail if Gmail rewrites the ID. Record the Gmail `id` from the send response in the same step that sets `sent`. Leave unclear rows as `unknown` for a person to resolve. Do not retry them automatically.
- **Body storage.** Bodies go into the S3 or Blob path `mail/<ws>/<eml>`. AGENTS.md says only `public/` is anonymously readable, so check that Vercel Blob mode is not public by default. Blob URLs are unguessable but public.

## Simpler alternatives

- **Thin P1:** connect Gmail (S+R), send and reply from a record, auto-log known-contact mail through polling `history.list` every 1–2 minutes. Defer Pub/Sub push, the never-log UI and backfill. This removes the OIDC endpoint, the topic IAM grant and the watch renewal loop.
- **Key on Gmail ids per mailbox first.** Use `(workspaceId, mailboxId, gmailThreadId)` on `mailbox_message`, and dedupe across mailboxes on the inbound RFC Message-ID, which is reliable for received mail. Add a cross-mailbox conversation key later. This avoids the activity key migration.
- **Keep `activity` free of email detail.** Put only "N emails with X" summary rows in the synced `activity` table, and serve every email detail (subject, snippet, body) through `GET /api/mail/*` with a visibility check. One rule then covers the whole privacy model.
- **Reuse the existing pieces:**
  - Reuse `Connections` for OAuth state, sealing and the Settings card, by adding an optional `oauth` override per catalog entry (client id and secret).
  - Skip `MailAccounts` as a separate service, and skip moving the cipher helpers.
  - Keep one `connection` row as the mailbox if one mailbox per workspace connection is enough.
  - Add `history_id` and `address` columns, or a 1:1 `mailbox_state` table.
- **Leave Jev alone for now.** Keep in-chat sends going through `turn-memory`. Defer the API → agent `email.sent` hook until scheduled sends exist.
- **Defer sequences and tracking until there is demand.** Treat them as a separate project after the workflows engine ships, and keep `crm.email` as the only hook.