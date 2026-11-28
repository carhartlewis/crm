# Connect Gmail in Settings → Connections

Status: open
Blocked by: 03, 05

A per-entry OAuth override in the catalog/Connections (client id + secret, token_endpoint_auth_method), first-party Gmail card, sealed tokens, proactive refresh with a KV cache, needs_reconnect on invalid_grant, disconnect revokes. Desktop runs consent in the system browser. Needs GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET from a separate Google Cloud project.
