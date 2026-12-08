---
description: Use before your first call to any connections__comp__ tool in a chat. It gives each Comp AI tool's exact name and parameter names, and the mistakes that make calls fail.
---

# Call Comp AI tools without errors

Comp AI tools are not in your tool list. Call each one with
`eve__tool({ name: "connections__comp__<tool>", input: { … } })`. `input` is a JSON object, never a
string, and `name` stays outside `input`.

## Rules

- Use the parameter names below exactly. A name the tool doesn't take is dropped, so the call
  fails as if you left it out. Never guess `controlId` or `personId` from another tool.
- Compliance tools are snake_case: `control_id`, `person_id`, `policy_id`, `owner_user_id`.
  Reads take the record as `id`: `get_control({ id })`. Memory tools stay camelCase.
- `get_control` takes a control id (`ctl_…`) or a control's code: an SCF id such as `IAC-02`,
  or a custom control's code.
- Owners and assignees are member user ids from `list_members`, never names or emails.
- Times are ISO dates or times, such as `2027-03-31`.
- A task whose producer starts with `hub:` closes by itself when its source is resolved. Never
  try to complete or cancel it; do the work it names instead.
- Signals, a control's state, evidence status and scores are derived by the hub. Change a
  control's status, add proof, or fix the source; never try to set them.
- When a call fails, read the error. It names the parameters the tool takes. Fix the input once;
  never send the same input again. If it fails twice, go on without that tool.
- "Only owners and admins can …" is an answer, not an error: tell the member who can do it.
- To add or remove a SOC 2 profile (trust services criteria), call `update_framework_profiles`
  with the SOC 2 id (`frm_…`) and its current `profiles` from `list_frameworks` plus or minus the
  change: a profile left out stops counting. Never archive a framework to change its profiles.
- To build a custom framework, call `create_framework` once with every requirement and each
  one's `controls`. Link SCF controls by SCF id (`search_scf` finds them); create a control with
  `create_control` only for what SCF lacks, then `link_controls` it and give it proof needs with
  `add_evidence_item`. A custom control's `code` never looks like an SCF id (`IAC-02`): use a
  prefix such as `ACME-AC-1`, or leave it out.
- To change a catalog framework (SOC 2, ISO 27001), read `list_requirements` first, then edit in
  place with `add_requirements`, `update_requirement`, `link_controls` or `unlink_control`; never
  archive it and build a custom copy. Adopting again keeps every edit.
- `requirements`, `controls` and `control_ids` are lists: send them all in one call. A new link is
  `equal` with strength 10, and a new control has weight 5, unless you say otherwise.
- Removing a requirement or unlinking a control or evidence item can be undone:
  `restore_requirement`, `link_controls` and `update_evidence_item` with `add_control_ids`. An
  archived framework comes back with `adopt_framework` and its key, custom ones too.
- A vendor finding closes for good only when a full scan no longer finds it: setting it
  `resolved` is not proof. `scan_vendor` takes a connection id (`cnx_…`) from `get_vendor`.
- `wont_fix` on a high or critical finding needs `acceptance`: `{ expires_at, residual_likelihood,
  residual_impact, note? }`, with `expires_at` at most 365 days away. Only owners and admins send it.
- A pentest finding resolves only when a retest or a later pentest no longer finds it. Setting
  `accepted` on a high or critical one needs the same `acceptance`. `retest_pentest_finding` sends
  test traffic to the workspace's app, so ask before it; only owners and admins start one.
- A browser `capture` step answers with a capture id (`cap_…`). Read `list_evidence`
  with the page's SCF domains and attach the capture to every item it proves, one `add_evidence_proof({ evidence_id, summary,
  capture_id })` each: the proof's file is the stamped capture. Never attach a `screenshot` file,
  and never invent a capture id.
- `schedule_evidence_capture` repeats a capture for all its recurring items in one workflow
  (`evidence_id` plus `also_evidence_ids`), as often as the most frequent. It uses the
  sign-in the member already has in this chat's browser (it runs in their desktop app), so there
  is nothing to save or set up first.
- `draft_policy_version` takes the tool facts its text names (`identity_provider`,
  `device_management`, `cloud_provider`, `code_host`, `ticketing`: a tool key or `none`). Load
  `draft-policy` before you write policy text.

## Signatures

`?` marks an optional parameter. `R` reads; `W` changes Comp AI.

```text
R connections__comp__lookup_company(includeStyleguide?, domain?, name?, email?)
R connections__comp__read_web_page(url)
R connections__comp__list_members()
R connections__comp__get_brand_guidelines(companyId?)
R connections__comp__search_memory(query, companyId?, contactId?, dealId?)
W connections__comp__remember(text, companyId?, contactId?, dealId?, replaces?)
W connections__comp__forget(factId, companyId?, contactId?, dealId?)
R connections__comp__list_calendar_events(start, end, pageToken?)
R connections__comp__list_frameworks()
R connections__comp__get_framework_score(framework)
R connections__comp__list_requirements(framework, include_removed?)
R connections__comp__list_controls(framework?, state?, owner_user_id?, domain?, limit?)
R connections__comp__list_evidence(domains?)
R connections__comp__get_control(id)
R connections__comp__search_scf(query, limit?)
R connections__comp__list_tasks(status?, assignee_user_id?, limit?)
R connections__comp__list_people(id?, status?, limit?)
R connections__comp__list_policies()
R connections__comp__get_policy(id)
R connections__comp__list_policy_templates()
R connections__comp__get_policy_template(key)
R connections__comp__list_vendors()
R connections__comp__get_vendor(id)
R connections__comp__list_risks(status?)
R connections__comp__get_risk(id)
W connections__comp__adopt_framework(key, profiles?)
W connections__comp__update_framework_profiles(id, profiles)
W connections__comp__create_framework(name, description?, requirements?)
W connections__comp__update_framework(id, name?, description?)
W connections__comp__add_requirements(framework_id, requirements)
W connections__comp__update_requirement(id, code?, name?, text?, parent_code?)
W connections__comp__restore_requirement(id)
W connections__comp__link_controls(requirement_id, controls)
W connections__comp__create_control(name, description, code?, domain?, weight?, cadence?, question?)
W connections__comp__update_control_definition(id, name?, description?, question?, weight?, cadence?, code?)
W connections__comp__add_evidence_item(control_ids, name, frequency, description?)
W connections__comp__update_evidence_item(id, name?, description?, frequency?, add_control_ids?)
W connections__comp__update_control(id, status?, not_applicable_reason?, owner_user_id?, notes?)
W connections__comp__add_evidence_proof(evidence_id, summary, collected_at?, capture_id?)
W connections__comp__create_task(title, description?, priority?, assignee_user_id?, due_at?, framework_id?, requirement_id?, control_id?, evidence_id?, risk_id?, person_id?, vendor_id?, policy_id?)
W connections__comp__update_task(id, title?, description?, status?, priority?, assignee_user_id?, due_at?)
W connections__comp__add_person(name, email, title?, department?, manager_person_id?, employment?, status?, started_at?)
W connections__comp__update_person(id, name?, email?, title?, department?, manager_person_id?, employment?, status?, started_at?, left_at?)
W connections__comp__record_person_check(person_id, kind, status, subject_id?, valid_until?)
W connections__comp__create_policy(name, description?, owner_user_id?, approver_user_id?, review_frequency?)
W connections__comp__draft_policy_version(policy_id, body, facts?, drift_fact?)
W connections__comp__create_vendor(name, domain?, criticality?, owner_user_id?, data_shared?, is_subprocessor?)
W connections__comp__update_vendor(id, name?, domain?, criticality?, status?, owner_user_id?, data_shared?, is_subprocessor?, review_due_at?)
W connections__comp__create_risk(title, description?, category?, scf_risk_id?, owner_user_id?, treatment?, treatment_note?, review_due_at?, control_ids?, inherent_likelihood?, inherent_impact?, residual_likelihood?, residual_impact?)
W connections__comp__update_risk(id, title?, description?, category?, owner_user_id?, treatment?, treatment_note?, status?, review_due_at?, control_ids?, inherent_likelihood?, inherent_impact?, residual_likelihood?, residual_impact?)
W connections__comp__archive_framework(id)
W connections__comp__remove_requirement(id)
W connections__comp__unlink_control(requirement_id, control_id)
W connections__comp__unlink_evidence(evidence_id, control_id)
W connections__comp__revoke_evidence_proof(id, reason)
W connections__comp__archive_record(kind, id)
W connections__comp__publish_policy(policy_id, version_id)
W connections__comp__accept_risk(risk_id, expires_at, residual_likelihood, residual_impact, note?)
R connections__comp__list_vendor_findings(vendor_id?, severity?, status?, control?)
W connections__comp__scan_vendor(connection_id)
W connections__comp__set_vendor_finding_status(finding_id, status, acceptance?)
R connections__comp__list_pentests(target?, status?)
R connections__comp__list_pentest_findings(target?, run_id?, severity?, status?, control?)
W connections__comp__retest_pentest_finding(finding_id)
W connections__comp__set_pentest_finding_status(finding_id, status, acceptance?)
W connections__comp__start_workflow(name, request)
R connections__comp__list_browser_signins()
W connections__comp__schedule_evidence_capture(capture_id, evidence_id, also_evidence_ids?, signin_id?, expect_text?, account?, summary?)
```

For a parameter's allowed values (a status, a priority, a check kind), call `eve__search` with the
tool's full name. Its result gives the full signature with descriptions.

## Examples

```json
{ "name": "connections__comp__get_control", "input": { "id": "IAC-02" } }
{ "name": "connections__comp__update_control", "input": { "id": "ctl_…", "status": "implemented" } }
{ "name": "connections__comp__add_evidence_proof", "input": { "evidence_id": "evd_…", "summary": "Reviewed the access list on 3 December; every account has an owner." } }
{ "name": "connections__comp__add_evidence_proof", "input": { "evidence_id": "evd_…", "summary": "Google Workspace user list, 42 users, captured 3 December.", "capture_id": "cap_…" } }
{ "name": "connections__comp__schedule_evidence_capture", "input": { "capture_id": "cap_…", "evidence_id": "evd_…", "expect_text": "Users", "account": "admin@acme.com" } }
{ "name": "connections__comp__create_framework", "input": { "name": "Acme customer standard", "requirements": [{ "code": "AC-1", "name": "Access is reviewed", "controls": [{ "control": "IAC-17" }] }] } }
{ "name": "connections__comp__record_person_check", "input": { "person_id": "psn_…", "kind": "background_check", "status": "passed" } }
```
