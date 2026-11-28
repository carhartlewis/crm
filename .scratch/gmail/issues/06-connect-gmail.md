# Connect Gmail in Settings → Connections

Status: local sign-in implemented under ADR 0041. Production setup is tracked separately.
Blocked by: 03, 05

A per-entry OAuth override in the catalog/Connections (client id + secret, token_endpoint_auth_method), first-party Gmail card, sealed tokens, proactive refresh with a KV cache, needs_reconnect on invalid_grant, disconnect revokes. Desktop runs consent in the system browser. Needs GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET from a separate Google Cloud project.

## Comments

- 2026-11-28: Blocked on the Google Cloud project limit for lewis@trycomp.ai (trycomp.ai org, quota at -6 even after "My Project 10554" was shut down). A project quota increase (20 projects, billing account 016573-45F7E5-298E66) was submitted to Google Cloud Trust & Safety; reply expected in about 2 business days. Then: create "CRM Mail", enable the Gmail API, External consent screen (support email support@trycrm.ai or the owner's), scopes openid, email, gmail.send, gmail.readonly, Web client with redirect URIs http://localhost:3001/api/connections/callback and https://<app origin>/api/connections/callback.
- 2026-11-28: Instead of a new project, the client lives in the existing, previously unused project **comp-ai-cloud-test** ("Comp AI Cloud Test"). Done there: Gmail API enabled; Google Auth Platform branding "CRM" (support and contact email lewis@trycomp.ai); audience External, publishing status Testing, test user lewis@trycomp.ai; data access scopes openid, userinfo.email, gmail.send (sensitive), gmail.readonly (restricted); Web client "CRM Gmail" 73488039752-faor2v021kp304ajonpknf3cj7uoifo3.apps.googleusercontent.com with redirect URIs http://localhost:3001/api/connections/callback and https://localhost:3000/api/connections/callback. GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET are in apps/api/.env (gitignored); placeholders in apps/api/.env.example.
- Still to do: add the production redirect URI; branding home page, privacy policy, terms and authorised domain; then "Publish app" (Testing refresh tokens expire after 7 days) and submit verification (issue 10). The project quota request is still open with Google.
