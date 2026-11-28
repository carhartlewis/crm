# @crm/mail: Google OAuth, Gmail REST client, MIME, memory Gmail

Status: open
Blocked by: 01

Server-only package: PKCE + offline OAuth with a granted-scope parse, a Schema-decoded Gmail client (messages.send/get/list, history.list, attachments.get, sendAs.list), an RFC 5322 MIME builder and parser, and createMemoryGmail in ./testing with an injected clock. A check-types script. Tests only. Verify with one live send whether Gmail keeps a client-set Message-ID.
