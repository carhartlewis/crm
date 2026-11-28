# @crm/core/email: pure mail rules

Status: resolved

normaliseMessageId, isNeverLogged, attributeOwner, associationsFor (primary company + open deals), sendLimitFor. bun:test.

## Comments

- 2026-11-28: Built `@crm/core/email` (`packages/core/src/email/index.ts`, client-safe, imports only `effect` and `../records`). Tests are in `email.test.ts` (28 tests).
  - Addresses: `normaliseAddress`, `addressDomain`, `parseNamedAddress`. Schemas: `EmailAddress` (branded, canonical), `EmailAddressFromString` (decodes any spelling), `NamedAddress`, plus `toEmailAddress`.
  - Message-IDs: `normaliseMessageId` (`<left@right>`, no folding, the domain in lower case, the left part keeps its case), `MessageId` schema, `parseMessageIds`, `conversationKey` (first References, else In-Reply-To, else own id), `parentMessageIds`, `replyReferences`.
  - Never-log: `normaliseNeverLogPattern` (form validator; `acme.com` and `@acme.com` become `*@acme.com`), `NeverLogPattern` schema, `isNeverLogged` (exact or `*@domain`, case-insensitive, no subdomains), `loggableAddresses`, `NEVER_LOG_LIMIT` = 500.
  - `attributeOwner`: one user on the email gets it; more than one gets the contact owner; otherwise `null`, and the caller keeps the mailbox owner.
  - `associationsFor(contact, policy)`: the primary company (`contact.company_id`) plus up to 5 open, unarchived deals, newest `createdAt` first. `AssociationPolicy` = `primary_company_and_open_deals` (default) | `primary_company` | `none`.
  - `sendLimitFor`: `gmail` 350 and `workspace` 1,000 (HubSpot's numbers). `accountKindFor(hd)`, `SEND_LIMIT_WINDOW_MS`.
  - Not built: `renderTemplate` and `classifyOpen` (P2 issues).
- 2026-11-28 (review): No changes needed. The rules match research.md section 3 (one user, several users, contact owner, never-log at 500 entries, `*@domain`) and spec line 81 (cap at 1,000 as HubSpot does). Note: `@crm/mail` `normalizeMessageId` keeps the domain's case. Build every stored key with `normaliseMessageId` from this module.
