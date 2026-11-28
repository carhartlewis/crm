## hubspot

# HubSpot Gmail integration: capability report

Research date: 2026-11-28. All facts come from knowledge.hubspot.com unless the text says otherwise. Statements marked **[inferred]** are not in HubSpot's documentation.

## 0. HubSpot has three separate Gmail surfaces

| Surface | How it reaches Gmail | Main job |
|---|---|---|
| **Connected inbox** ("individual work email"), in Settings > General > Email | Server-side Google OAuth. The FAQ also mentions IMAP. | Send from the CRM as the user, schedule sends, edit drafts, log mail automatically, log replies, import historical mail, inbox automation |
| **HubSpot Sales Chrome extension** | Browser extension that works inside the Gmail web UI. It needs Chrome running and a signed-in HubSpot session. | Log and track checkboxes in the Gmail composer, templates, sequences, documents, meetings, snippets, tasks, payments, contact profiles, live notifications |
| **HubSpot Connector for Gmail** (Google Workspace Marketplace add-on) | Apps Script add-on in Gmail and Calendar | CRM sidebar, file a message or event to HubSpot, create and edit records, AI draft replies, works on mobile |

Sources: https://knowledge.hubspot.com/connected-email/connect-your-inbox-to-hubspot · https://knowledge.hubspot.com/connected-email/use-sales-tools-in-the-hubspot-sales-chrome-extension · https://workspace.google.com/marketplace/app/hubspot_connector_for_gmail/251841487292

## 1. Per-user inbox connection and permissions

- **Where:** Settings > General > Email > "Connect email account". During connection, the user can tick an optional box to turn on **Inbox Automation**.
- **What HubSpot can do after connection:** "read, modify, create, and send" mail. It stores replies, outgoing mail, headers, subjects, distribution lists, aliases, send times and bodies. HubSpot also discloses access to contacts, calendar and tracked-link URLs. It scans email content to find the emails a user chose to track.
- **Exact Google scopes:** HubSpot does not publish them. Google's consent text for read, send and modify access matches the `https://mail.google.com/` or `gmail.modify` scope family **[inferred]**. A HubSpot Product Team reply in the Community says the connection once also asked for Calendar, Drive and Search Console access, and that a reconnect now asks "only the necessary scopes". Source: https://community.hubspot.com/t/google-calendar-integration-permissions-why/13247
- **Outlook, for comparison:** HubSpot documents these scopes: Mail.ReadWrite, Mail.Send, Calendars.Read and Calendars.ReadWrite. Source: https://knowledge.hubspot.com/connected-email/troubleshoot-office-365-inbox-and-calendar-connection-errors
- **Workspace add-on scopes, as listed on the Marketplace:**
  - Gmail: "Manage drafts and send emails when you interact with the add-on". "View your email messages" when you interact with the add-on and while it runs. "View your email message metadata". "Run as a Gmail add-on".
  - Calendar: "See, edit, share, and permanently delete all the calendars you can access". "See/Edit the events you open". "Run as a Calendar add-on".
  - Other: "Connect to an external service", primary email address, personal info.
  - These are narrow scopes that apply only while the add-on runs. They are not a background mailbox grant.
- **Chrome extension:** It works on the Gmail web page itself (browser and DOM access). It does not need its own Google OAuth grant for the composer features **[inferred]**. The extension's own permissions page returned 404, so I could not verify this.
- **Restrictions:**
  - Gmail accounts in Google's Advanced Protection Program are not supported.
  - Users with a View-Only seat cannot connect an inbox.
  - One address cannot be both an individual inbox and a team inbox.
  - The user needs the "Personal email access" permission.
- **Disconnect:** Settings > Integrations > Email Integrations > Disable, or revoke access in the Google account.

## 2. Send from the CRM as the user, and reply threading

- Users can send and receive Gmail messages, schedule sends and edit drafts in HubSpot. Mail goes out through the user's Gmail address, so it shows in Gmail Sent **[inferred for Gmail]**. The FAQ covers the Sent-folder copy only for IMAP: HubSpot uses the special-use `\Sent` folder, or else the first folder with "sent" in its name.
- **Threading:** A reply stays in the CRM thread only when it keeps the same subject line. If the subject changes, HubSpot treats it as a new thread and does not log it under "Log replies only".
- HubSpot warns that forwarding a sent email, deleting its text and changing the recipient can thread unrelated mail together, because the messages still reference the original. It tells users to start new emails from templates instead of reply or forward.
- **Reply associations:** A one-to-one reply sent from a record takes the same associations as the first email in the thread. If a reply comes from a different address than the original recipient, it logs to the contact already tied to the thread, and HubSpot does not create a new contact.
- **Attachment limit for sending:** 20 MB in total for outgoing attachments, inline images included.

Sources: https://knowledge.hubspot.com/email/log-email-replies-in-the-crm · https://knowledge.hubspot.com/connected-email/hubspot-crm-email-integration-faq

## 3. Automatic logging and matching

**Contact email logging rules** (Settings > Objects > Activities > Email Log & Track):

1. **Log replies only.** A reply logs only if it is in a thread that is already logged. The original must have been sent from the CRM, or from the extension or add-in with Log ticked. Further conditions:
   - The inbox was connected when the reply arrived.
   - The reply went to an active user's connected inbox.
   - The subject did not change.
   - The recipient is not on a never log list.
2. **Log all emails from known contacts (default).**
   - Logs every email from an existing contact to a user.
   - Logs every email that a user sends from outside the CRM (Gmail web, mobile app) to an existing contact.
   - Does not log mail to recipients who are not contacts.
3. **Create new contacts from logged emails.** Same as option 2, plus HubSpot creates a contact when an unknown sender writes to a connected inbox.

**Matching**

- **Contacts:** matched by the exact email address in the contact's Email property.
- **Companies and deals:** these follow the activity association settings (https://knowledge.hubspot.com/object-settings/configure-automatic-activity-associations).
  - Default: the contact's **primary company** plus the **5 most recent open deals** (not closed-won and not closed-lost).
  - A Super Admin can change this to None, Log to all (up to 500 most recent associations), Log to 1 most recently associated, or Log to Primary Company.
  - Emails from shared or team inboxes are **not** associated automatically.
  - HubSpot does not document domain-based association of an email to a company. Company links come through contact-to-company associations. HubSpot's separate auto-create-company-from-contact-domain setting creates those links. Source: https://knowledge.hubspot.com/object-settings/automatically-create-and-associate-companies-with-contacts
- **Extension:** the user picks the records to associate before sending, from the dropdown next to Log (contacts, companies, deals, tickets). A HubSpot icon next to an address shows that the address matches a contact. A "Create as new contacts" checkbox creates the missing ones. The sender becomes the owner if the contact has no owner.

**Email attribution (which user gets credit)**

- One user on the email: that user.
- Several recipients and one of them is a user: that user. An address counts as a user's if it is their connected email, their login email or an alias.
- Several recipients and more than one user: the contact owner.

**Exclusions: the never log list** (https://knowledge.hubspot.com/connected-email/add-emails-and-domains-to-the-never-log-list)

- There is a personal list ("Only You") and an account list ("All Users", managed by Super Admins). Each holds up to **500** entries, in `name@domain.com` or `*@domain.com` format.
- Effects:
  - No contact is created.
  - Nothing logs to the contact or to any associated record.
  - Tracking events show only in the activity feed.
  - CRM sends to a listed address still go out, but they do not log.
  - BCC and forwarding logging also skip listed addresses.
- Add your own company domain to stop internal mail from logging.
- If an email has several recipients, it still logs to the recipients that are not listed.
- The list is not retroactive. It does not apply to third-party integrations.
- For meetings, the list applies only to meetings that come from calendar sync. Meetings booked in HubSpot still log. When several users are on a meeting, the meeting owner's list decides.

**Other exclusions and limits**

- Addresses that were permanently deleted (GDPR) do not log.
- With data privacy settings on, a legal basis is needed.
- Attachments over 50 MB do not log, but the email itself still logs.
- Emails sent with customised Gmail layouts cannot be tracked or logged.
- Turning logging on does not log earlier mail.
- The sending address must belong to a user, a connected inbox or an alias.

**BCC and forwarding addresses** (https://knowledge.hubspot.com/connected-email/log-email-in-your-crm-with-the-bcc-or-forwarding-address)

- These need no connected inbox. HubSpot matches the To address to a contact and creates the contact if it does not exist. CC recipients also become contacts. BCC recipients do not.
- The email associates to the contact, the contact's primary company and the 5 most recent open deals.
- Limit: 40 MB. BCC logging alone does not track opens or clicks.

**Body redaction (beta, Super Admin):** HubSpot logs the sender, recipients, subject and attachments, and replaces the body with "[Email body content redacted]". It applies to the whole account and only to mail logged after it is turned on. Redacted content cannot be restored.

## 4. Open and click tracking

Source: https://knowledge.hubspot.com/connected-email/understand-hubspot-sales-email-open-and-click-tracking

- **Opens:** an invisible 1-pixel image. HubSpot records an open when the image loads. Image blocking or plain-text format stops it.
- **Clicks:** HubSpot rewrites links to redirect through a HubSpot domain, then sends the reader on to the real URL.
  - Only hyperlinked text is tracked, not bare URLs.
  - Plain-text one-to-one emails get no click tracking.
  - An account can connect one custom sales tracking domain (CNAME), and only for one-to-one emails.
  - Click tracking needs a Sales Hub seat.
- **Several recipients:** they all get the same pixel, so the notification says "Someone". These events are left out of reports. A forwarded email keeps the original pixel and links.
- **Inferred open:** if there is a click or reply but no recorded open, HubSpot sets the open count from 0 to 1 at the time of the click or reply. This happens once only.
- **Bots:** HubSpot drops non-human opens and clicks, and events from forwarding addresses. Apple Mail Privacy Protection is not addressed. The article notes only that preview panes can trigger opens.
- **Consent:** HubSpot cites France and Italy as countries that need consent first. With privacy settings on, only contacts with a legal basis are tracked.
- **Real-time notifications** need Chrome running with the extension. Notifications also appear in the activity feed and on the contact timeline.

## 5. Sequences

Sources: https://knowledge.hubspot.com/sequences/create-and-edit-sequences · https://knowledge.hubspot.com/connected-email/sales-email-send-limits · https://knowledge.hubspot.com/sequences/unenroll-from-sequence

**Step types**

- Automated email: starts a new thread, or replies in the thread of an earlier sequence email.
- Manual email task, call task and general task.
- LinkedIn InMail and connection request tasks, which need Sales Navigator.
- A task step can pause the sequence until the task is done.
- A sequence holds at most 10 email templates.

**Timing**

- Delays are counted in business days, up to 90. A delay of 0 means the step runs straight away.
- "Execute steps on business days only" is on by default.
- The send window is a time range. HubSpot picks the best time inside it from past opens and the contact's time zone.
- Tasks are created at the start of the day in the enrollment time zone, and are due at 5pm by default.

**Automatic unenroll**

- Default triggers: a reply to any sequence email, or a meeting booked through a sequence link.
- Other triggers: a bounce, a sequence creator who is downgraded or deleted, and optionally a reply from anyone at the same company. With that option on, a reply outside the sequence also counts.
- Out-of-office replies usually do not unenroll. The exception is a Gmail auto-reply sent to an Outlook inbox, which HubSpot does not recognise, so the contact is unenrolled.
- Further triggers, such as a form submit or a page view, need workflows.

**Requirements:** a Sales or Service Hub Professional or Enterprise seat, Sequences permission, and a connected **individual** inbox. Team inboxes cannot send sequences.

**Send limits**

| Limit | Value |
|---|---|
| Sequence emails per day, Professional seat | 500 |
| Sequence emails per day, Enterprise seat | 1,000 |
| One-to-one emails per day, free Gmail | 350 |
| One-to-one emails per day, Google Workspace | 1,000 |

- All limits run on a **rolling 24 hours**. Sequence sends are checked 24 hours backward and 24 hours forward.
- The sequence count includes scheduled and paused enrollments.
- Bulk enrollment sends at most **3 emails per minute**.
- A custom daily limit (Professional or Enterprise) overrides both the provider limit and the sequence limit.
- At the limit, the user must pick another send date.

## 6. Templates, snippets and personalisation tokens

Sources: https://knowledge.hubspot.com/connected-email/use-sales-tools-in-the-hubspot-sales-chrome-extension · https://knowledge.hubspot.com/conversations/how-do-i-add-personalization-tokens-to-a-template-or-snippet

- **Templates:** insert, create or edit from the Gmail toolbar. A sent Gmail message can be saved as a template.
- **Tokens:** they can use contact, company, deal, ticket and sender (HubSpot user) properties. Placeholder tokens (free text filled in before sending) exist only in sales templates. If a recipient is added after insertion, the tokens fill again.
- **Snippets:** reusable text blocks, inserted by name or by a `#shortcut`. Free accounts get 3. Tokens in snippets fill only on the Email tab of a CRM record. Curly braces in a snippet break the template renderer.

## 7. Scheduled send

Source: https://knowledge.hubspot.com/one-to-one-email/schedule-a-one-to-one-email-from-the-crm

- Needs a connected Gmail, Office 365 or IMAP inbox. HubSpot-hosted email cannot schedule one-to-one sends.
- Options: best time (Professional or Enterprise), tomorrow at 8am, or a custom time, up to **6 months** ahead.
- The email is held on HubSpot's server and sent at the set time. It does **not** show in Gmail Drafts. If the inbox is disconnected at send time, the email does not go out.
- A scheduled email cannot be edited, only deleted and created again. Only the scheduler or a Super Admin can cancel it.
- A scheduled send does not create the follow-up task.

## 8. Attachments and documents

- **Attachment logging:** emails under 50 MB log with their attachments. Attachments on mail sent outside the CRM go to the record's Attachments section. Attachment logging can be turned off.
- **Limits:** 20 MB per outgoing email. BCC logging allows 40 MB.
- Server-side scanning, for example Defender Dynamic Delivery, can stop inbound attachments from logging.
- **Documents:** a tracked link to a file hosted on HubSpot, inserted from the toolbar. HubSpot reports per-viewer views. Needs Starter or higher.
- **Payments:** a payment link for a product. Needs Starter or higher and the payments tool set up.

## 9. Visibility: shared or private

- Logged correspondence is visible to other users in the account by default.
- HubSpot has no per-email "private" toggle.
- **CRM emails permission** (separate View, Edit and Delete settings): *All CRM emails* / *Their team's CRM emails* (emails the user or a teammate is on as From, To, CC or BCC) / *Their CRM emails* (only emails the user is on). The restriction hides emails from that user only. The emails stay on the timeline and in reports. A change takes effect after the user logs out and back in. Source: https://knowledge.hubspot.com/email/limit-access-to-logged-emails-in-the-crm
- **Team inboxes:** everyone on the team sees all incoming mail.
- **Body redaction (see section 3):** the account-wide way to keep bodies out.
- **Retention:**
  - Bodies fetched from connected inboxes are stored for 14 days and then purged.
  - Metadata is kept for up to 60 days.
  - Logged timeline emails are kept until the email or the account is deleted, then purged within 90 days.
  - Sequence emails are kept indefinitely.

## 10. Historical mail sync

- **There is no automatic back-sync.** Logging and inbox automation process only new mail after connection.
- **Import historical email data** (beta, Sales Hub Professional or Enterprise, a Super Admin opts the account in):
  - A Super Admin sets the date range. Users can choose their own range only if the admin allows it. **HubSpot does not state a maximum look-back or a maximum message count.**
  - Two modes: "existing contacts only", or "import & create new contacts". The user picks which addresses to create.
  - An email is imported only if a selected contact is in From, To, CC or BCC. Only messages inside the date range are imported, even from longer threads.
  - Companies and deals are then linked through the automatic association rules.
  - Left out: never log list entries, the user's own address, duplicates, and optionally promotional or transactional mail.
  - An email notification arrives when the import is done.
  - The screenshots show Gmail. A Community answer says the feature is Gmail-only, but the article does not say so.
  - Source: https://knowledge.hubspot.com/connected-email/import-historical-email-data
- **Manual:** the user opens a past message in Gmail and clicks Log, one message at a time. View-Only seats cannot do this.
- **Inbox automation** (all plans, Settings > General > Email > Inbox Automation):
  - Reads the bodies (signatures included) and metadata of all new incoming and outgoing mail.
  - Fills in contact first name, last name and phone number from signatures.
  - Marks follow-up intent as recommended tasks in a daily digest.
  - Covers new mail only. Data it already captured stays when the feature is turned off.
  - Source: https://knowledge.hubspot.com/connected-email/connected-inbox-automation

## 11. Chrome extension compared with the Workspace add-on

| Feature | Chrome extension | Workspace add-on (HubSpot Connector for Gmail) |
|---|---|---|
| Log or track checkbox on compose | Yes | Files messages after the fact ("attach email to contact or lead") |
| Open and click tracking | Yes | Not listed |
| Live notifications | Yes, needs Chrome running | No |
| Templates, snippets, sequences, documents, meetings links, payments, follow-up tasks, prospecting agent | Yes | Not listed |
| CRM sidebar: view and create contacts, companies, deals, custom objects | Contact profiles | Yes, plus calendar events |
| AI draft replies | — | Yes, listed as "ChatGPT-generated" |
| Mobile Gmail | No | Yes, including dial from HubSpot |
| Permission model | Browser extension | Narrow add-on scopes that apply only while it runs |

Extension settings: the gear icon opens default "Log and track settings" per inbox. Account Access can set account-wide defaults. Tracking needs no inbox connection, but automatic logging of mail sent outside the extension needs one. The extension conflicts with Mailtrack, Yesware and similar tools.

## 12. Calendar and meetings

Source: https://knowledge.hubspot.com/integrations/use-hubspots-integration-with-google-calendar-or-outlook-calendar

- **Calendar sync:**
  - Events made in Google Calendar with existing contacts log to their timelines. HubSpot matches the attendee's address to the contact's Email property.
  - Unknown guests do **not** become contacts. Group addresses are not expanded.
  - Only the primary calendar syncs, and private events do not sync.
  - Only events created after connection sync. Older meetings must be logged by hand.
  - A user can connect Google or Outlook, not both.
  - Recurring events: HubSpot's articles disagree. One says the next 5 events sync, up to 1 year ahead. Another says only the first event syncs.
- **Meetings tool:** scheduling pages check free and busy time and create the event. Google Meet links are created only for bookings on a connected Google Calendar.
- From Gmail, the extension can insert a scheduling page link or propose times in the email body.
- A meeting booked from a sequence link unenrolls the contact.
- Connecting a Google calendar for meetings also connects that inbox in email integrations. The inbox can later be disconnected while the calendar stays connected.

## 13. Background sync or on-demand

| Feature | Mechanism |
|---|---|
| Auto-log inbound and outbound mail ("known contacts" or "create contacts" rule) | **Background.** A continuous server-side mailbox sync must see mail sent from the Gmail UI or mobile and every inbound reply. HubSpot does not say whether it uses Gmail `users.watch` with Pub/Sub or polling **[inferred: push or history-ID polling]**. |
| Reply logging on logged threads | **Background.** It needs the inbox connected when the reply arrives. It matches on thread and subject. |
| Sequence stop on reply, bounce or out-of-office handling | **Background.** Inbound mail is watched while an enrollment is active. |
| Inbox automation (signature parsing, recommended tasks) | **Background.** It scans all new mail. |
| Calendar sync to meetings logging | **Background.** Only events created after connection. |
| Scheduled sends and sequence sends | **Server-side jobs** that use the stored OAuth token. They fail if the inbox is disconnected. |
| Open and click tracking | **Event-driven** through HubSpot's pixel and redirect endpoints. No mailbox sync needed. |
| Send from the CRM, drafts | On demand, through the API. |
| Historical import | On demand, as a one-off bulk job the user starts, with a date range. |
| Manual "Log" of a past email in Gmail | On demand, in the extension. |
| Extension log or track on compose; templates, snippets, documents, meetings | On demand, client-side at compose time. |
| Workspace add-on filing | On demand. Its scopes apply only "when you interact" or "when the add-on is running". |

## Gaps in HubSpot's public documentation

- The exact Google OAuth scope strings for the connected inbox.
- Whether the sync uses Gmail push (`watch`) or polling.
- How far back the historical import can reach.
- Whether Apple Mail Privacy Protection opens are filtered.
- Whether the "log to 5 most recent deals" option still exists. The current settings article does not mention it.

---

## gmailmcp

# Google's official remote Gmail MCP server: research report

Endpoint `https://gmailmcp.googleapis.com/mcp/v1`. I checked it on 2026-11-28 against the docs and the live server. The server answers `tools/list` without a token, so the tool list and annotations below come from the server itself, not only from the docs.

## Sources
- Tool reference: https://developers.google.com/workspace/gmail/api/reference/mcp
- Gmail setup guide: https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server
- Per-tool pages: https://developers.google.com/workspace/gmail/api/reference/mcp/tools_list/<tool>
- Setup guide for all Workspace MCP servers: https://developers.google.com/workspace/guides/configure-mcp-servers
- Form elicitation (user approvals): https://developers.google.com/workspace/guides/mcp-elicitation
- Security and Model Armor: https://developers.google.com/workspace/guides/configure-mcp-security
- Live checks: `POST /mcp/v1 tools/list`, `https://gmailmcp.googleapis.com/.well-known/oauth-protected-resource/mcp/v1` and `https://accounts.google.com/.well-known/oauth-authorization-server`

## 1. Endpoints and release stage
- **`/mcp/v1`** has 30 tools: "Recommended primary endpoint for MCP hosts and clients that support form elicitation. Exposes all tools and full result sets."
- **`/mcp/v1self`** has 25 tools. It drops `send_message`, `reply`, `forward`, `apply_sensitive_message_label` and `apply_sensitive_thread_label`: "Fallback endpoint for MCP hosts that don't support form elicitation … Exposes only tools and results that work without form elicitation under default policy."
- **Release stage: GA, with one caveat.** The setup guide for all servers says "This guide covers setup for generally available Google Workspace MCP servers". It lists Gmail as a normal server. Only Classroom and Universal Search are marked Developer Preview.
  - The caveat: some per-tool pages still show a "Developer Preview" banner (`create_draft`, `list_drafts`, `list_labels`, `label_thread`). Those banners are probably stale, because the live descriptions are newer than the pages. For example, the live `create_draft` has `includeSignature` and the page does not.
- **Transport:** Streamable HTTP. The server is stateless: no `initialize` session, and discovery uses `server/discover`. The elicitation guide uses the MCP 2026-07-28 spec (stateless HTTP / MRTR).

## 2. Tools (live `tools/list`, 30 tools)

Annotation key: RO = `readOnlyHint`, D = `destructiveHint`, I = `idempotentHint`, OW = `openWorldHint`.

| Tool | RO | D | I | OW | What it does and its main inputs |
|---|---|---|---|---|---|
| `send_message` | F | F | F | **T** | "Sends a new email message immediately." Inputs: `to/cc/bcc, subject, body, htmlBody, attachments, includeSignature, draftId, replyToMessageId, replyThreadId` |
| `reply` | F | F | F | T | Replies to one message. Inputs: `messageId, body, htmlBody, replyAll, to/cc/bcc` (these override the default recipients), `attachments, includeSignature` |
| `forward` | F | F | F | T | Forwards one message. Inputs: `messageId, to/cc/bcc, forwardText, htmlBody, attachments` (added to the original's attachments), `includeSignature` |
| `create_draft` | F | F | F | F | Inputs: `to/cc/bcc, subject, body, htmlBody, replyToMessageId, attachments, includeSignature` |
| `update_draft` | F | F | F | F | Merges fields into a draft. "WARNING: Attachments are NOT merged." |
| `list_drafts` | T | F | F | F | Inputs: `query, pageSize, pageToken, view` |
| `get_draft` | T | F | F | F | Inputs: `draftId, messageFormat` |
| `search_threads` | T | F | T | F | Gmail query syntax. Inputs: `pageSize` (default 20, max 50), `pageToken, includeTrash, view` (IDS_ONLY / METADATA_ONLY / MINIMAL / SUMMARY) |
| `get_thread` | T | F | T | F | Inputs: `threadId, messageFormat` |
| `get_message` | T | F | T | F | Inputs: `messageId, messageFormat` (MINIMAL / METADATA_ONLY / PLAIN_TEXT (default) / FULL_CONTENT / **RAW**) |
| `list_labels` | T | F | T | F | Lists labels |
| `create_label` / `update_label` | F | F | F | F | Name, colour and visibility |
| `label_message` / `label_thread` | F | F | T | F | Adds labels |
| `unlabel_message` / `unlabel_thread` | F | **T** | T | F | Removes labels |
| `update_message_labels` | F | F | T | F | Adds and removes labels in one atomic call |
| `trash_message` / `trash_thread` | F | T | T | F | Soft delete |
| `untrash_message` / `untrash_thread` | F | F | T | F | "does not return the message to the Inbox" |
| `mark_*_spam` | F | T | T | F | Marks spam |
| `unmark_*_spam` | F | F | T | F | Removes the spam mark |
| `apply_sensitive_message_label` / `apply_sensitive_thread_label` | F | T | T | F | Input: `labelOption`. The description says "Prefer `trash_*` or `mark_*_spam` instead." |
| `create_filter` | F | F | T | F | Needs `gmail.settings.basic` or `gmail.settings.filters` |
| `list_filters` | T | F | T | F | Lists filters |

### Answers to the specific questions
- **Can it send mail?** Yes. `send_message`, `reply` and `forward` send. `send_message` with `draftId` sends a draft "as is".
- **HTML body:** yes, through `htmlBody`, with `body` as the plain-text alternative. Inline images use `cid:attN` only: "Other images in `htmlBody` are removed."
- **Attachments:** yes, as base64 `content` with `filename`, `mimeType` and `inline`. The limit is 25 MB in total: "upload the file to Drive first."
- **Custom headers:** no. There is no `headers`, `from`/send-as alias, `replyTo`, `Message-ID` or raw MIME input. Recipients must be "a valid plain email address … The 'Name <email>' format is NOT supported."
- **In-Reply-To and References:** you cannot set them directly. Threading is implicit, through `replyToMessageId`, `replyThreadId` ("Compatible with all scopes including send-only (gmail.send)") or the `reply` tool.
- **Search, list and get threads:** yes. `get_message`/`get_thread` with `RAW` returns raw MIME, and the outputs include `historyId`, `internalDate` and `viewUrl`.
- **Missing tools:** there is no tool to download attachments. Outputs carry attachment IDs and metadata only, but `RAW` format returns the whole MIME. There is also no `delete_draft`, no batch tool and no permanent delete. The elicitation guide says "permanent deletion is blocked for third-party agents."

## 3. OAuth
- **Protected-resource metadata:** the 401 response returns `WWW-Authenticate: Bearer resource_metadata="https://gmailmcp.googleapis.com/.well-known/oauth-protected-resource/<tool>"`. The metadata names `authorization_servers: ["https://accounts.google.com/"]`. Its `scopes_supported` lists every Gmail scope, including `gmail.send`, `gmail.send.self`, `gmail.messages.*`, `gmail.drafts.*`, `gmail.labels*` and `gmail.settings.filters*`.
- **Scopes the setup guide tells you to add:** `gmail.readonly`, `gmail.compose`, `gmail.modify`, and `gmail.settings.basic` ("required only when calling `create_filter`").
- **Scopes per tool:**
  - `send_message` accepts any one of `mail.google.com`, `gmail.compose`, `gmail.modify`, `gmail.send` or `gmail.send.self`.
  - `forward` needs `mail.google.com` or `gmail.modify`.
  - `reply` accepts `gmail.send`, `gmail.compose` or `gmail.modify`.
- **No dynamic client registration and no Client ID Metadata Documents.** Google's authorization-server metadata has no `registration_endpoint` and no `client_id_metadata_document_supported`. It advertises PKCE S256 and `client_secret_post`/`client_secret_basic`. The docs never mention either feature.
- **A pre-registered Google Cloud OAuth client is required:**
  - "User-delegated OAuth 2.0 client IDs that call the Gmail MCP server must have **Use this client for an AI-powered agent** selected in Google Auth Platform > Clients."
  - Without that setting, "requests return a generic `invalid token` error."
  - If the same client also serves non-agent features, Google says to create a separate client.
  - You must enable the Gmail API (`gmail.googleapis.com`) and the Gmail MCP API (`gmailmcp.googleapis.com`) in the same project as the client.
  - The guide uses `access_type=offline` to avoid hourly sign-in prompts.
- **Service accounts:** domain-wide delegation works. "Requests to the MCP server from these service accounts aren't rejected for missing the agent setting." But "Google Workspace MCP servers still return form elicitation prompts for human-in-the-loop confirmation on sensitive tool calls made through domain-wide delegation user impersonation."

## 4. Use by a third-party SaaS on behalf of many users
- **Multi-user is supported:** "Multi-user or custom setup: If multiple users will sign in with your OAuth client…" The SaaS supplies its own agent-flagged OAuth client and project, and each user consents.
- **The docs do not cover public distribution.** The guide only describes Internal audience, or External with test users. Personal mode "works only for your Google Account and doesn't require app verification."
  - My inference, not stated on these pages: `gmail.readonly`, `gmail.modify`, `gmail.compose` and `mail.google.com` are Google restricted or sensitive scopes. A public External app would therefore need the normal Google OAuth verification. For restricted scopes that includes the CASA security assessment.
- **Human approval (the main constraint for a backend agent):**
  - "Because Google Workspace evaluates its policies server-side on every call, your client must be prepared to handle an `InputRequiredResult` response on any `tools/call`."
  - "Sending messages … outside the user's domain typically requires explicit confirmation."
  - "Trashing actions always require per-call confirmation without persistent approval."
  - "creating a Gmail filter … still require[s] confirmation once per call."
  - A draft is a self-write: "creating a Gmail draft … run[s] without confirmation."
  - The approval flow returns `resultType:"input_required"` with an opaque `requestState`. The client then retries the call with `inputResponses` (`ALLOW_ONCE`, `DENY_ONCE`, `ALLOW_TOOL_ALWAYS`, `ALLOW_AUDIENCE_ALWAYS` and others). A saved "always" choice pre-approves matching future calls from the same agent.
  - **Result:** a background agent with no user present will stall on external sends unless the user or an admin has pre-approved them.

## 5. Workspace admin controls
- **No admin is required for personal accounts.** If project creation is restricted, an org admin must grant Project Creator.
- **Admin console:** Agents > Settings > **User review for external agents** has four categories, each set to Allow, Require approval or **Block**:

| Category | Default |
|---|---|
| External collaboration | Require approval, except when the user always allows |
| Internal collaboration | Require approval, except when the user always allows |
| External data access | Require approval, except when the user always allows |
| Internal data access | Allow |

- A blocked call returns `AdminPolicyBlock`.
- These rules "apply to external agents calling Google Workspace MCP tools and the [CLI]. They don't apply to standard Google Workspace REST APIs or partner integrations."
- Other controls: OAuth app access control, domain-wide delegation control, DLP, audit logs, and the security investigation tool. Model Armor floor settings are optional (configure-mcp-security).
- IAM: "You also can't use IAM policies or permissions to control access to Google remote MCP servers" (docs.cloud.google.com/mcp/overview).

## 6. Quotas and pricing
None of the pages I read gives quotas or pricing. They presumably follow the underlying Gmail API project quotas, but I found no source for that.

## 7. What it cannot do compared with the Gmail REST API
- **No push notifications:** no `users.watch` and no Pub/Sub. You cannot get new-mail notifications.
- **No incremental sync:** no `users.history.list`. `historyId` is exposed but cannot be queried, so sync means polling `search_threads` (max 50 per page).
- **No raw MIME send:** no `messages.send` with raw MIME and no `messages.import`/`insert`. You cannot set custom headers (`In-Reply-To`, `References`, `List-Unsubscribe`, `Reply-To`, tracking headers), a send-as alias or a `From` display name.
- **No attachment download:** no `messages.attachments.get`. `RAW` format works around this, inside response size limits.
- **No batch calls:** no `batchModify`/`batchDelete`, no permanent `delete`, no `drafts.delete`.
- **No settings beyond filters:** no send-as, signatures, forwarding, vacation or delegates. Only `create_filter` and `list_filters` exist (there is no filter delete), and `includeSignature` only reads the web signature.
- **Limited addressing:** no "Name <email>" recipients, and inline images must be `cid:` attachments.
- **Approval gates:** server-side approval prompts can block sends, trashing and filters. The REST API has no such gates.
- **No DCR or CIMD**, so an MCP client cannot onboard itself. Each deployment needs a Google Cloud project with the agent flag set.

---

## google-oauth

# Google OAuth rules for Gmail access in a multi-tenant SaaS CRM (checked 2026-11-28)

## 1. Summary

- `gmail.send` is a **sensitive** scope. It needs the standard verification only. It does not need the security assessment.
- `gmail.readonly`, `gmail.modify`, `gmail.compose` and `gmail.metadata` are **restricted** scopes. They need restricted-scope verification and a **CASA security assessment every year**.
- `gmail.labels` is **non-sensitive**.
- The CRM is multi-tenant, so its consent screen must be External. An Internal consent screen works only for your own Workspace organization, so it cannot serve customers.
- A CRM that reads or syncs mail must pass restricted-scope verification and CASA before more than 100 users can connect.
- Google's Gmail MCP server does **not** remove this work. It uses the same restricted scopes through an OAuth client that you register (section 9).

## 2. Scope classification

Source: https://developers.google.com/workspace/gmail/api/auth/scopes

| Scope | Class | Verification | Annual CASA |
|---|---|---|---|
| `gmail.labels` | Non-sensitive | Basic brand verification | No |
| `gmail.send` | Sensitive | Sensitive-scope verification | No |
| `gmail.readonly` | Restricted | Restricted-scope verification | Yes |
| `gmail.compose` | Restricted | Restricted-scope verification | Yes |
| `gmail.modify` | Restricted | Restricted-scope verification | Yes |
| `gmail.metadata` | Restricted | Restricted-scope verification | Yes |
| `gmail.insert`, `gmail.settings.basic`, `gmail.settings.sharing`, `https://mail.google.com/` | Restricted | Restricted-scope verification | Yes |

- `gmail.compose` is restricted, so "drafts only" does not avoid CASA.
- `gmail.metadata` is also restricted, so "headers only" sync does not avoid CASA.
- Only "send only" (`gmail.send`), plus `gmail.labels` if you need it, avoids CASA.
- Google tells you to "Only request the narrowest scopes that are needed for your app's functionality." If you request more, Google can reject the submission or send it back.
  - https://support.google.com/cloud/answer/13461325

## 3. Restricted-scope verification and the CASA assessment

Sources:
- https://support.google.com/cloud/answer/13465431
- https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification
- https://developers.google.com/terms/api-services-user-data-policy

**Steps**
1. Set the privacy policy, homepage and terms URLs on the consent screen.
2. Verify the domain in Search Console.
3. Write a justification for each scope.
4. Record a demo video that shows the OAuth flow and how the app uses each scope.
5. Do a Limited Use compliance review.
6. Do the security assessment. It is the last step: Google's Trust & Safety team contacts you when it is time to start.

**The assessment**
- The framework is CASA (Cloud App Security Assessment) from the App Defense Alliance. It is based on OWASP ASVS.
- A CASA-authorized third-party assessor does the assessment and issues a Letter of Validation (LOV). You submit the LOV to Google.
- **Frequency:** Every year. "All applications must be revalidated every year." The policy says apps must "pass an annual security assessment and obtain a Letter of Assessment from a Google-designated third party."

**Tiers**
- Google assigns the tier by risk: user count, the scopes the app requests, and other signals.
- The current help text says assurance level **AL1 or AL2**. Older text says **Tier 2 / Tier 3**.
- A level can go up when the user base or the data handling changes. An app that was validated at AL2 (or Tier 3) stays at that level in later years.
- A typical server-side SaaS that stores or processes Gmail data on its own servers gets Tier 2 (AL1) at the start. It can move up as it grows.

**Accelerators**
- Existing SOC 2, ISO 27001 or HITRUST certifications can shorten the work. You must still use an authorized CASA assessor.

**Timeline**
- Google cites about 2–3 weeks for Tier 2 and 4–6 weeks for Tier 3 for the assessment alone.
- The complete restricted-scope review can take several months. Google's unverified-app page says "verification may take several months."

**Cost**
- Google cites third-party assessor fees of about **US$500–4,500**.
- Third-party sources (not checked against Google or TAC, mostly undated) give these prices:
  - TAC Security Tier 2: about $540 basic, $720, and $1,800 enterprise.
  - Tier 3: about $4,500. Some vendors claim much higher figures.
  - Sources: https://www.switchlabs.dev/post/casa-tier-2-tier-3-security-review-providers-pricing-and-the-cheapest-option, https://docs.nango.dev/integrations/google-security-review
- Ask the assessor for a current quote before you budget.

**Re-verification triggers**
- You add new scopes.
- You change the product name.
- You add redirect URIs or JavaScript origins.
- You change the OAuth client.
- Source: https://support.google.com/cloud/answer/7454865

## 4. Limited Use requirements

Sources:
- https://developers.google.com/terms/api-services-user-data-policy
- https://developers.google.com/workspace/workspace-api-user-data-developer-policy

These rules apply to sensitive and restricted scopes. They also apply to derived, aggregated or anonymized data.

- **Use:** Use the data only to provide or improve user-facing features that are "visible and prominent."
- **Transfer:** Do not transfer the data. These exceptions apply:
  - to provide user-facing features, with the user's consent;
  - for security;
  - to comply with law;
  - in a merger, acquisition or asset sale, with explicit prior consent.
- **Human access:** No human may read the data. These exceptions apply:
  - with the user's affirmative agreement for specific messages;
  - for security, such as abuse investigation;
  - for legal compliance;
  - for internal operations on aggregated, anonymized data.
- **Prohibited uses:**
  - ads, including retargeting and personalized ads;
  - sales to ad platforms, data brokers or information resellers;
  - credit-worthiness or lending decisions;
  - "building databases (including databases for model training purposes)."
- **AI/ML:** You must not use the data "to create, train, or improve a machine learning or artificial intelligence model" beyond "that specific user's personalized model."
  - Generative-AI summaries count as an approved productivity use.
  - The Workspace policy also asks apps to:
    - make users confirm MCP, tool, skill or agentic actions at a granular level;
    - protect against prompt injection (Model Armor or an equivalent).
- **Disclosure:** You must show an affirmative Limited Use statement in the app or on your website. An example:
  > "The use of information received from Google Workspace APIs will adhere to the Google User Data Policy, including the Limited Use requirements."
- **Privacy policy:** It must fully document how the app handles Google user data. It must be the one linked from the consent screen.
- **Downstream:** Your employees, agents, contractors and successors must comply. This includes LLM subprocessors: they need zero data retention and no training on the data.

## 5. Unverified apps, testing mode, and apps that skip verification

Sources:
- https://support.google.com/cloud/answer/7454865
- https://support.google.com/cloud/answer/13464323

**Unverified-app warning**
- An unverified External app that requests sensitive or restricted scopes shows the "Google hasn't verified this app" screen before the consent screen.

**User cap**
- The cap is "100 new users in total, after the app presents the unverified app screen." It is a total for the project, not a cap per day or per tenant.
- Google can change the cap based on reputation and risk.
- Security Checkup can mark the app as risky.

**Testing mode**
- An External consent screen in "Testing" status allows only the listed test users. I understand the limit to be 100 test users, but I did not confirm this on a Google page in this pass.
- Refresh tokens expire after 7 days (section 7).
- Development, testing and staging projects are not subject to verification. Keep them as projects separate from production.

**Verification is not needed when:**
- The app is in **Personal mode**: only the creator's account can use it.
- The app has **fewer than 100 users**.
- The project is a dev, test or staging project.
- A service account accesses only the service's own data.
- The app is **Internal**: the project is owned by a Workspace or Cloud Identity organization, the consent screen is set to Internal, and only users in that organization use the app.
- A Workspace admin marks the app as **trusted** in the Admin console, or installs it from the Marketplace for their users.
- Even without verification, the app must comply with the User Data Policy.

**What this means for a multi-tenant CRM**
- An Internal consent screen is not possible: customers are in other organizations.
- Admin trusting removes the warning screen, and granular consent, for that customer's domain. It does not remove the general verification duty for a public app.
- The policy says the restricted-scope requirements "don't apply" when the app is used "only within your own Google Workspace domain."

## 6. Incremental authorization

Source: https://developers.google.com/identity/protocols/oauth2/web-server

- Sign in with `openid email profile` only. Ask for Gmail scopes later, when the user connects Gmail.
- Send `include_granted_scopes=true` on the second request. Then "the new access token will also cover any scopes to which the user previously granted the application access."
- **Granular consent:** Users can untick individual scopes. The app "must verify which scopes were actually granted" by reading the `scope` field of the token response. Disable features whose scopes the user refused.
  - Domain-wide delegation and Trusted apps skip granular consent: they get all the scopes or none.
- **Refresh token:**
  - Send `access_type=offline` to get a refresh token.
  - Google returns it only on the first authorization.
  - To get a new one, send `prompt=consent`, or the user must revoke the grant first.
- **Verification still applies:** Incremental auth does not avoid verification. Every scope the app can request must be on the verified consent screen. Otherwise the unverified screen shows.
- **For this CRM:** better-auth Google sign-in can stay on basic scopes. A separate "Connect Gmail" flow requests the Gmail scopes. That flow can be a second OAuth client or the same client.
  - With one client, the sign-in client becomes the restricted app and goes through the full review.
  - A separate project or client for Gmail keeps sign-in out of the restricted review and lets you change sign-in without re-verification. It is not required.

## 7. Refresh token behaviour

Source: https://developers.google.com/identity/protocols/oauth2

A refresh token stops working when:
- **Testing mode:** The External consent screen is in "Testing" status. The token expires in **7 days**. The exception is an app that requests only basic profile, email or openid scopes. This makes it hard to run a pilot with real mailboxes before verification.
- **Not used for 6 months:** The token stops working.
- **Password change:** The user changes their password and the token contains **Gmail scopes**.
- **Token limit:** There are more than **100 refresh tokens per Google Account per OAuth client ID**. Google silently invalidates the oldest. Reuse one token per user. Do not mint a new token on every connect.
- **Time-based access:** The user granted access for a limited time and that time ended.
- **Revocation:** The user revokes access, or an admin policy changes.

Handle `invalid_grant` by marking the connection "needs reconnect."

## 8. Gmail API quotas, sending limits, push notifications and sync

### Quotas
Source: https://developers.google.com/workspace/gmail/api/reference/quota

- **Per project:** 1,200,000 quota units per minute.
- **Per user per project:** 6,000 quota units per minute.

| Method | Units |
|---|---|
| `messages.send`, `drafts.send` | 100 |
| `watch` | 100 |
| `messages.get` | 20 (60 with `full`, `raw` or `html` format) |
| `threads.get` | 40 (120 with `full` format) |
| `messages.list` | 5 |
| `history.list` | 2 |

- Use the `metadata` or `minimal` format to reduce cost.
- At 100 units per send, the per-user quota allows about 60 sends per minute in theory. The mailbox sending limits are the real cap.

### Mailbox sending limits (Workspace)
Source: https://knowledge.workspace.google.com/admin/gmail/gmail-sending-limits-in-google-workspace

- 2,000 messages per user per day, rolling 24 hours.
  - 1,500 for mail merge.
  - 500 for trial accounts.
- **Gmail API:** 500 recipients per message.
- 10,000 total recipients per day.
- 3,000 unique external recipients per day.
- If a user exceeds a limit, they cannot send for up to 24 hours.
- Consumer `@gmail.com` accounts have lower limits. About 500 per day is the commonly cited figure, but I did not check it on a Google page in this pass.

### Push notifications
Source: https://developers.google.com/workspace/gmail/api/guides/push

1. Create a Pub/Sub topic.
2. Grant `gmail-api-push@system.gserviceaccount.com` publish rights on it. Domain-restricted-sharing org policies can block this grant.
3. Create a push (webhook) or pull subscription.
4. Call `users.watch` with the topic and optional `labelIds`. The call returns `historyId` and `expiration`.

- **Renewal:** You "must call the watch method at least once every 7 days." Google recommends once a day.
- **Payload:** `message.data` is base64url JSON with `emailAddress` and `historyId`. Acknowledge with HTTP 200, or Pub/Sub retries.
- **Limits:** At most 1 notification per second per user. Google drops the excess. Notifications can come late or not at all, so poll `history.list` as a fallback.
- `users.stop` ends notifications.
- Pub/Sub has its own price and quotas.

### Sync
Source: https://developers.google.com/workspace/gmail/api/guides/sync

- Store the last `historyId`. Call `history.list?startHistoryId=…` to get the changes (added messages, label changes).
- If the ID is too old, the API returns **HTTP 404**, and you must do a full sync.
- History is "typically available for at least one week," but it can be much shorter.

## 9. Google's Gmail MCP server

Sources:
- https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server
- https://developers.google.com/workspace/gmail/api/reference/mcp
- https://developers.google.com/workspace/guides/configure-mcp-servers

**What it is**
- Endpoint: `https://gmailmcp.googleapis.com/mcp/v1`. It is GA.
- It has 30 tools, including `send_message`, `reply`, `forward`, `search_threads`, `get_thread`, the draft tools, the label tools, and the trash and spam tools.
- `/mcp/v1self` has 25 tools and no send, reply or forward.

**How you set it up**
- You enable the Gmail MCP API in **your** Cloud project.
- You create **your own** OAuth client. It is a Web application client with "Use this client for an AI-powered agent."
- You add the scopes `gmail.readonly`, `gmail.compose`, `gmail.modify`, and `gmail.settings.basic` (for `create_filter`).

**Verification**
- These are the same **restricted** Gmail scopes, so verification works the same way.
- The docs say only **Personal mode** (the creator's own account) "doesn't require app verification."
- For other setups, the docs say: use Internal if you can; otherwise use External with test users.
- Google publishes no exemption for the MCP server. A multi-tenant CRM that connects customer mailboxes through it is still an External app that requests restricted scopes. It still needs:
  - restricted-scope verification;
  - annual CASA;
  - Limited Use compliance.
- Community and third-party posts agree: an Internal client in one Workspace domain is exempt; an External client is not.
  - https://discuss.google.dev/t/building-enterprise-ai-agents-with-adk-and-the-gmail-mcp-server/397198
- The MCP server does not let you request fewer scopes. Its tool set needs restricted scopes even for read-only use, so it can be broader than a send-only Gmail API integration.

**What it changes**
- It removes your own Gmail-API tool code.
- It adds admin controls: user review policies for external agents, agent attribution, DLP, and audit logs.
- It enforces approvals through form elicitation on `/mcp/v1`.

**Inference, not stated by Google:** Tokens still pass through your backend. This matches this repo's gateway pattern. CASA looks at your servers that store or handle those tokens and the data. The MCP server does not reduce that scope.

## 10. Options for this CRM

1. **Send only (`gmail.send`):**
   - Needs sensitive verification only, with no CASA.
   - You get no inbox sync or reply tracking. You can only log mail that the CRM itself sends.
2. **Read, sync, or drafts (`gmail.readonly`, `gmail.metadata`, `gmail.compose`, or `gmail.modify`, or the Gmail MCP server):**
   - Needs restricted verification, annual CASA (about $540+ per year for Tier 2), and possibly months of review.
   - You also need a Limited Use statement and must not train models on the data.
   - The LLM provider must have zero data retention.
3. **Before verification:**
   - Stay under the 100-user cap.
   - Or ask pilot customers' Workspace admins to mark the client as trusted.
   - Do not use Testing mode for real pilots: its 7-day refresh tokens will break them.

The ADR-0013 connection gateway (encrypted tokens in the API) fits the CASA requirements. CASA asks for encryption at rest, data deletion on request, and access controls.

---

## code

# Gmail integration: code map for the CRM monorepo

All paths are relative to /Users/lewiscarhart/crm.

## 1. Connections

### How a catalog entry works
- `packages/integrations/src/catalog.ts:10-30`: `Integration` = `{id, name, vendor, domain, summary, description, mcpUrl}`. Nothing in an entry is per-app (no scopes, client ids or endpoints). `id` is also the tool prefix.
- `catalog.ts:43-52`: **Superhuman** is already a mail entry ("draft, reply to or send"). There are about 38 entries and no Gmail or Google entry. `integrationById` is at `:422`.
- `custom.ts:73-89`: `customIntegration()` turns a workspace's custom MCP URL into the same `Integration` shape. `connectorUrlError` (`:30`) accepts only public https URLs.

### oauth.ts: can it take a client id and secret per app?
- The MCP SDK's `auth()` discovers everything. It finds the authorization server through RFC 9728 and RFC 8414, then registers through CIMD (`clientMetadataUrl`) or dynamic registration (`:14-20`).
- `OAuthClientConfig.clientId` exists (`:44-45`). `clientInformation()` falls back to `{client_id: config.clientId}` (`:109-114`).
- **`clientId` is never set anywhere.** The only config is built in `apps/api/src/services/Connections.ts:629-639`, and it sets `clientName`, `clientUri`, `redirectUrl=/api/connections/callback` and `clientMetadataUrl` (https only). That one config applies to every app, so nothing is per app.
- There is no field for a client secret:
  - `clientMetadata()` hardcodes `token_endpoint_auth_method: "none"` (`:60`).
  - `clientInformation()` returns only `client_id`.
- To support a secret, `OAuthClientConfig` (or a per-integration override) would need `clientSecret`, and `clientInformation()` would need to return `{client_id, client_secret}`. The SDK's `StoredOAuthClientInformation` has a field for it.
- The secret would come from `AppConfig`, as with `googleClientId` and `googleClientSecret` (`apps/api/src/config.ts:16-17`, `Config.Redacted`).
- A per-app config lookup would have to replace the single `deps.oauth` used in `Connections.ts:296,509`.
- **Important:** Google's Gmail REST API is not an MCP server with RFC 9728 discovery. Today's catalog and oauth path cannot connect it unless an MCP server fronts it, either one Google hosts or one of our own.

### Token storage and refresh
- `contract.prisma:583-600`, `model Connection`: `{id, workspaceId, userId, integration, access, credentials (sealed string), createdAt, updatedAt}`, with `@@unique([workspaceId, userId, integration])`. A connection is therefore per user per workspace. The table has no account email, sync cursor or scope columns.
- `Connections.ts`:
  - `Cipher` is at `:97-101`. `secretCipher` (`:519-525`) is AES-GCM through better-auth's `symmetricEncrypt`, keyed by `BETTER_AUTH_SECRET`.
  - `seal` and `open` are at `:270-278`, and `decodeCredentials` at `:183-192`.
  - A pending sign-in sits in KV under `connections:pending:<state>` with a 10-minute TTL (`:173-200`). `finish` (`:288-308`) calls `completeAuthorization` and then `store.save`.
- Refresh is lazy only:
  - `gatewayConnections` (`:489-515`) wraps credentials in `connectionAuth(..., onChange → store.setCredentials(row.id, seal(renewed)))`.
  - The MCP transport refreshes a token when a call fails with an expired one.
  - `refreshCredentials` (`oauth.ts:262-279`) exists but **nothing calls it**. There is no background or proactive refresh.
  - When the grant is gone, `ReconnectRequired` is thrown (`oauth.ts:71`), and the gateway answers "needs to be connected again".
- The Electric shape `connectionsSync` (`apps/api/src/http/sync-proxy.ts:151-160`) leaves out `credentials`.
- Routes are in `apps/api/src/http/routes.ts:711-790`:
  - the gateway is set up at `:721`
  - `/api/mcp` is wrapped in `auth.protectMcp`
  - `/api/connections/client-metadata.json` serves the CIMD
  - `/api/connections/callback` is the OAuth redirect.

### How the gateway exposes upstream tools
- `packages/integrations/src/gateway.ts`. Upstream tools are named `<integration.id>__<tool>` (`toolName`, `:56`). The agent's eve connection adds another prefix, so the agent sees `connections__<app>__<tool>` (`apps/agent/agent/connections/connections.ts`).
- The CRM's own tools are `crm__*`, passed in as `local` (`:33-37`, `:156`).
- `tools/list` filters by `allowsTool(access, annotations)` (`:146`). On `tools/call`, a read-only connection checks the tool's annotation again before running it (`:185-196`).
- `access.ts`:
  - `read` allows only tools with `readOnlyHint: true`.
  - `write` allows every tool.
  - A tool with no annotations counts as a write.
- The gateway is stateless. It opens a new upstream MCP client for each list or call (`withUpstream`, `:77-100`).
- Approvals: `packages/core/src/chat/index.ts:316-349`. `callKind` puts names with `send`, `create` and similar words in `CHANGING_NAME`. A tool that does not claim `readOnlyHint` is "risky" unless it says `destructiveHint: false`. `callDecision` then asks or runs according to the permission mode.

### UI
- `apps/web/src/routes/_authed/_workspace/settings/connections.tsx` and `connections.lazy.tsx` (113 lines)
- `apps/web/src/components/settings/connections-toolbar.tsx`, `connectors-panel.tsx`, `add-connector-sheet.tsx`

## 2. better-auth Google sign-in
- `packages/core/src/auth/server.ts:251-253`: `socialProviders: { google: { ...deps.google, prompt: "select_account" } }`. There is no `scope`, no `accessType: "offline"` and no `disableImplicitSignUp` or other options.
- Sign-in therefore asks only better-auth's default scopes (`openid email profile`). Without `access_type=offline`, Google normally does not return a refresh token.
- `GoogleClient` = `{clientId, clientSecret}` (`:54-57`). The values are injected from `apps/api/src/services/Auth.ts:96-99`, which reads `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` from `apps/api/src/config.ts:16-17`.
- Tokens are stored in the `account` table (`contract.prisma:58-77`: `accessToken`, `refreshToken`, `idToken`, `accessTokenExpiresAt`, `scope`). They are **not encrypted**: there is no `account.encryptOAuthTokens`.
  - The code already reads the Google `accessToken` from `account`, in `googlePicture` (`server.ts:200-210`).
- Gmail scopes could be added here incrementally:
  - `accessType: "offline"` on the provider.
  - Gmail scopes (`gmail.send`, `gmail.readonly` or `gmail.modify`, `gmail.compose`) requested at runtime with `authClient.linkSocial({ provider: "google", scopes: [...] })`.
  - Tokens obtained through `auth.api.getAccessToken`, which refreshes them.
  - `linkSocial`, `getAccessToken` and `accessType` are not used anywhere today.
- Trade-offs of this route:
  - Gmail scopes are restricted or sensitive, so the shared sign-in OAuth app would need Google's security verification.
  - The tokens would sit in plaintext and be tied to the user, not to the workspace.
  - Desktop sign-in uses its own handoff (`@crm/core/auth/desktop-handoff`), so the consent flow for extra scopes needs checking there.

## 3. Activity
- `contract.prisma:331-371`, `model Activity`:
  - `type` (`note|call|email|meeting|task|stage_change|enrichment`), `subject`, `body`, `occurredAt`, `dueAt`, `completedAt`, `companyId`, `contactId`, `dealId`, `createdById`, `meta` (jsonb).
  - `source` (`manual|email|calendar|agent`, default `manual`), `emailThreadId`, `calendarEventId`, `externalUrl`.
  - `@@unique([workspaceId, emailThreadId])` and `@@unique([workspaceId, calendarEventId])`.
- **Problems with the unique key:**
  - It is per workspace, not per mailbox. Gmail thread ids are local to each mailbox, so two members can collide on the same id.
  - When two members are on the same conversation, they have different thread ids, so the conversation is logged twice.
  - There is no `userId` or mailbox column, and no per-message row: one row per thread holds `meta.messages` and `meta.lastReplyAt`.
- ADR 0023 (`docs/adr/0023-contacts-deals-and-activity.md`): "Not yet: … email and calendar sync". Activity is written through `record-store.ts`, and logging an activity moves `last_activity_at` forward.
- ADR 0024 (`docs/adr/0024-fields-money-views-intel-tracking.md:32-35`): mail and calendar history comes from **the agent** reading connected apps through the gateway and calling `crm__log_email` and `crm__log_meeting`, one per thread or event.
- Existing ingest code:
  - Tools: `apps/api/src/services/intel-tools.ts:324-390` (`log_email`, `log_meeting`, `readOnly: false`).
  - Service: `apps/api/src/services/Intel.ts`. `EmailInput` is at `:225-236`, `activityInput` validation at `:388-420` and `upsertActivity` at `:497-531`. `upsertActivity` uses `activityBy(workspaceId, key, value)` to update or insert, then calls `touchAll`. `logEmail` (`:893-922`) sets `type: "email"`, `source: "email"` and `meta {messages, lastReplyAt}`.
  - Agent skill: `apps/agent/agent/skills/sync-email-calendar.md`. It runs on demand, searches 90 days per contact email, and names "Superhuman, Gmail or a custom mail connector".
  - Trigger: the "Sync email & calendar" button in `apps/web/src/components/records/activity-feed.tsx:92,203-213` calls `onSync`. The prompt is built in `apps/web/src/lib/record-agent.ts:86-89`, and the sync runs in the record's Agent tab.
- Sync to the web: `activitiesSync` (`sync-proxy.ts:146-148`) uses `workspace_id = $1` and sends all columns. **Email summaries are visible to every workspace member.** On the client:
  - `apps/web/src/lib/activities.ts:7,39` (`syncedRecords`, writePath `/api/activities`).
  - `activity-feed.tsx` handles the Email filter (`:118,140`), `activityMetaLine` (`:365`) and the `external_url` link (`:424-430`).
  - The feed appears in the company, contact and deal sheets.
- Activity types are listed in `packages/core/src/records/index.ts:109-126` (`ACTIVITY_TYPES`, `LOGGED_ACTIVITY_TYPES`).

## 4. Memory: sent emails and Jev
- `packages/memory/src/jev.ts:47-49`: `Candidate.what: "chat_message" | "sent_email"`. At `:231`, the prompt says "wrote in an email".
- `apps/agent/agent/lib/turn-memory.ts`:
  - `isSendEmailTool` (`:25-33`) uses a name heuristic: `send|reply|forward` plus `mail|message|email|draft`, but not `create_draft|save_draft|list|search|get_`.
  - `SentEmailInput` (`:54-85`) reads recipients and body from loosely named fields.
  - `sentEmailCalls` and `sentEmails` (`:127-150`) keep only calls whose result is not an error or a denial.
  - Candidates are built at `:175-214`.
- `apps/agent/agent/lib/memory-provider.ts`: after each turn, Jev judges each candidate. Recipients pick the companies through `companiesForEmails` (`:63-66`). A kept email becomes a note with `kind: "email"` (`:132`) through `memory.remember`.
- **How a sent email reaches Jev:** only when the agent itself calls a connected app's send tool during a chat turn, such as `connections__superhuman__send_*`. Mail a member sends directly in Gmail, or a future background sync, never reaches Jev. ADR 0021 says the chats themselves are never saved.

## 5. CRM tools
- `apps/api/src/services/crm-tools.ts`. The `tool()` helper (`:233-290`) prefixes the name with `crm__` and maps `readOnly → readOnlyHint` and `destructive → destructiveHint` (default false). It decodes input with a Schema and names any parameter the agent got wrong.
- The tools are listed from `:356`. The module also composes `fieldTools`, `intelTools` and `enrichmentTools`.
- **There is no tool that sends or drafts email.** The email-related tools are:
  - `crm__log_email` (intel-tools)
  - `crm__log_activity` (`:703`, type `email` allowed)
  - `search_memory`, whose description mentions "sent emails" (`:740`)
- The agent sends mail only through a connected app such as Superhuman.

## 6. Existing specs
- `.scratch/connections/spec.md` is 5 lines: what has shipped (Granola and Superhuman catalog, gateway, Connections page). Its issues (`01-production-proxy-well-known.md`, `02-sign-in-resume.md`, `03-workspace-switch.md`, `04-live-check.md`) say nothing about email or Gmail.
- `.scratch/workflows/spec.md` (draft v3, no work started):
  - `:42` puts email sends out of scope: "The CRM has no email provider yet. `crm.email` comes when one exists."
  - `:737`: `crm.email` is planned for Phase 5.
  - The event catalog (`:177-188`) has no email events. Gmail would add events such as `email.received` and `email.sent`.
  - The engine design is BullMQ in the API: a `workflows` queue, `dispatch` and `schedule-tick` jobs, a 1-minute scheduler, and `workflow_event` rows written in the same transaction (`:190-198`).
- There is nothing on sequences anywhere. The only sequence tools are the outreach apps in the catalog: Outreach, Instantly, lemlist, Mixmax.

## 7. Research queue as a model for a mail sync worker
- `apps/api/src/services/research-bullmq.ts`:
  - BullMQ runs on Bun's `RedisClient` through `createBunRedisClient` (`:142`), under the prefix `crm:bull`.
  - `createResearchQueue` (`:144-162`) dedupes by `jobId` with `removeOnComplete` and `removeOnFail`.
  - `startResearchWorker` (`:169-209`) uses global concurrency through `setGlobalConcurrency`. When no slot is free, the job moves back to the delayed set (`moveToDelayed` plus `DelayedError`). `maxStalledCount` is 3.
  - Per-workspace slots are a Lua sorted set (`createRedisSlots`, `:35-80`).
- `research-queue.ts`: job Schema (`:19-35`), limits, `runResearchJob`, and in-memory slots and ends for tests.
- The Effect layer is in `apps/api/src/services/Research.ts:295-345`. `acquireRelease` handles the queue and the worker, and a sweep repeats on `Schedule.spaced`. Nothing uses `upsertJobScheduler` (BullMQ's repeat scheduler).
- A Gmail sync could reuse this shape: a `mail-sync` queue, a `jobId` of `mail:<connectionId>`, and a repeat scheduler or `history.list` polling per connection.
  - It needs a cursor (`historyId`) stored per connection.
  - It needs proactive token refresh through `refreshCredentials` or better-auth `getAccessToken`.
  - Judging which threads matter belongs to the agent. Under the rule that intelligence goes in the agent and not the API, the worker should fetch and hand off, not decide.

## What's missing
- An OAuth client config per app with a client secret: `oauth.ts` hardcodes `"none"`, and `clientId` is unused.
- Any Gmail or Google catalog entry, and any MCP server for Gmail.
- Offline access and Gmail scopes on better-auth Google, and encryption of `account` tokens.
- Proactive token refresh, and any record of a connection's mailbox address or sync cursor.
- A per-user or per-mailbox key on `activity`, per-message rows, and a privacy or visibility rule for email bodies. Today `activity` syncs whole to the workspace.
- A background mail sync. Today sync is a manual button that sends a prompt to the agent.
- A `crm__send_email` or `crm__draft_email` tool, a send path from the API, and a way for sends made outside agent chats to reach Jev.
- Email events for workflows, and sequences.

## Natural seams for adding Gmail
1. **Option A, closest to ADR 0013.** Add a catalog entry whose `mcpUrl` points at a Google-hosted Gmail MCP, if one supports RFC 9728, or at a first-party MCP server in front of Gmail, which could be a new app. Add an optional `oauth` override per integration (`clientId`, `clientSecret` from `AppConfig`, `scopes`) in `catalog.ts`. Thread it through `Connections.ts:629`, `oauth.ts` `clientInformation()` and `clientMetadata()`. The gateway, access levels, approvals and turn-memory then work unchanged.
2. **Option B.** Gmail as a first-party connection, outside MCP discovery:
   - Store Google tokens in `connection.credentials` with the same sealed-blob format. This gives per-workspace isolation and encryption, unlike better-auth's `account`.
   - Expose `crm__gmail_*` or `crm__send_email` and `crm__draft_email` as `LocalTool`s in `crm-tools.ts`, with honest hints: `readOnly: false`, and `destructive: false` for drafts.
   - Make sure `isSendEmailTool` in `turn-memory.ts` matches the new names (`crm__send_email` passes as-is) so Jev still sees sends.
3. **Sync worker.** Add a new BullMQ queue modelled on `research-bullmq.ts`, plus `historyId` and mailbox-email columns, either on `connection` or in a new `mailbox_sync` table. The worker fetches deltas and calls the agent, or Intel's `upsertActivity` for direct matches on contact email.
4. **Schema migration in `contract.prisma`.** Change the activity unique key to `(workspaceId, userId/mailbox, emailThreadId)` or key it by RFC 822 `Message-ID`. Consider a column-limited activity shape if bodies should stay private.
5. **Workflows.** Add `email.received` and `email.sent` to the event catalog, and provide `crm.email` through the new send tool.