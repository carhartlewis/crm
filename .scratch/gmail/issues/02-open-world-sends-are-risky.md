# Sends that leave the CRM are risky in every mode

Status: open

Add `openWorldHint` to `CallHints` in packages/core/src/chat (callKind). `readOnly !== true && openWorld === true` => risky: Manual and Auto ask, Bypass runs it flagged, Plan refuses. Tests. Must land before any crm__send_email tool.
