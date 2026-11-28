# 0041: One mailbox per Google sign-in account

**Status:** accepted (2026-11). Supersedes the token and connect parts of
[0040](0040-gmail-sync-behind-the-api.md): Gmail access comes from Google sign-in, not from a
Connections card. The rest of 0040 stays. Spec: `.scratch/gmail/spec.md`, review
`.scratch/gmail/review.md` (point 6).

## Context

ADR 0040 planned a separate Google OAuth client and a "Connect Gmail" card in Connections. The
product decision of 2026-11-28 changes that: Google sign-in asks for `gmail.send` and
`gmail.readonly` with `openid email profile`, offline, with `prompt=consent`, so better-auth's
`account` row holds the Gmail tokens (encrypted with `account.encryptOAuthTokens`). Connections → Discover shows Google Mail first. Its card starts the same sign-in flow.

The sync needs state for each mailbox: the `history.list` cursor, the granted scopes and a
status. The review (point 6) found that a mailbox keyed on the Google account but owned by one
user breaks when two CRM users connect the same Google account, such as a shared `sales@`
mailbox or one person with two CRM logins. It asked us to choose one rule.

## Decision

- **A mailbox is the Gmail sync state of one better-auth Google `account` row**, in the
  `mailbox` table, 1:1 with `account` (`mailbox.account_id` is unique and cascades on delete).
  It holds the address, Google's `sub`, the granted scopes, the status
  (`active`, `needs_reconnect`, `paused`) and the last error. Each workspace records its own history id
  and last sync time in `mailbox_cursor`. It holds no
  tokens: they stay in `account`.
- **One owner, by construction.** better-auth links a Google account to one CRM user
  (`account` is unique on provider and account id). A second CRM user who signs in with the same
  Google account signs in as the first user. So a Google mailbox has exactly one owner, and two
  members can never hold the same mailbox. A shared `sales@` mailbox is its own CRM user when
  someone signs in with it.
- **A mailbox logs into every workspace its owner belongs to.** Each workspace keeps its own copy
  of a message (`email_message`, unique on workspace and normalised Message-ID), and
  `mailbox_message` records where that copy sits in the mailbox (Gmail message and thread ids),
  one row per workspace. Its key is (mailbox, Gmail message id, workspace), and a foreign key on
  (email message, workspace) makes each row point at its own workspace's copy.
- **There is no Gmail `connection` row.** The mailbox links to the `account` row, not to
  `connection`, and the Gmail tokens are never copied out of `account`.
- **Two members' mailboxes log one message once per workspace.** When a member's mailbox holds a
  message another member's mailbox already stored, the sync finds it by its Message-ID and only
  adds a `mailbox_message` row.
- **Missing scopes do not block sign-in.** Granular consent can drop the Gmail scopes. The
  person still signs in. The stacked sidebar card shows "Google Mail access not granted" with an action that asks
  again for the scopes (`linkSocial`, or sign in again). Without `gmail.readonly` the mailbox only
  sends.

## Consequences

- A member who belongs to two workspaces logs matching mail into both. The never-log list
  (`email_never_log`) applies per workspace, with a workspace list and each member's own list.
- Leaving a workspace stops new logging there. Mail already logged stays with the workspace.
- Removing the Google account (or the user) removes its mailbox and where its messages sit. The
  workspace keeps the messages.
- Gmail scopes now make sign-in the restricted app: verification and CASA cover the sign-in
  client.
- Code that reads `account` tokens directly must decrypt them or use better-auth's
  `getAccessToken`.
