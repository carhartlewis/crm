# Sends that leave the CRM are risky in every mode

Status: resolved

Add `openWorldHint` to `CallHints` in packages/core/src/chat (callKind). `readOnly !== true && openWorld === true` => risky: Manual and Auto ask, Bypass runs it flagged, Plan refuses. Tests. Must land before any crm__send_email tool.

## Comments

- 2026-11-28: `CallHints` in `packages/core/src/chat` has `openWorldHint`. `callKind` returns `risky` for a call that does not say `readOnlyHint: true` and says `openWorldHint: true`, so Manual and Auto ask, Bypass runs it with the reason `risky`, and Plan refuses it. A read with `openWorldHint: true` (such as `read_web_page`) stays a read. The hint flows through without other changes: the gateway passes upstream annotations unchanged (new gateway test with a `share_note` tool in the fake upstream), and eve gives the full annotations to `callApproval` (new agent test for every mode). `tool()` in `apps/api/src/services/crm-tools.ts` takes `openWorld?: boolean` and sets `openWorldHint` only when given, so existing tools keep their annotations; the future `crm__send_email` / `crm__reply_email` / `crm__schedule_email` must pass `openWorld: true`. `packages/integrations/src/access.ts` is not changed: read or write access uses only `readOnlyHint`. ADR 0040 (issue 01) already records the rule.
