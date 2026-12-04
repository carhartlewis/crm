---
description: Use before you write or rewrite a policy's text in Comp AI, from a template or from scratch. It covers the template set, filling in the company and its tools, and the facts every draft must carry.
---

# Draft a policy

A policy's text is saved as a draft version with `connections__comp__draft_policy_version`. Its
approver, an owner or an admin publishes or declines it on the policy sheet. Never publish a draft
yourself, and never call `connections__comp__publish_policy` unless the person asked you to
publish that exact version.

## Steps

1. Find the policy: `connections__comp__list_policies`, then `connections__comp__get_policy({ id })`
   for its current text. When the person wants a policy the workspace does not have, create it
   with `connections__comp__create_policy` first.
2. Pick a template. `connections__comp__list_policy_templates()` lists the policies SOC 2 and ISO
   27001 audits expect, such as `access-control` or `incident-response`, with the facts each
   names. Read one with `connections__comp__get_policy_template({ key })`. Start from the
   template whose name matches the policy; write from scratch only when none fits.
3. Search workspace memory with `connections__comp__search_memory({ query })` for the policy topic, responsibilities and operating practices. Use relevant facts to tailor scope and procedures. If memory is unavailable, use the linked controls, vendors and the person’s instructions. Ask in chat when a missing or conflicting fact materially changes a rule. Distinguish proposed requirements from statements about existing practices.

   Find the tools the workspace uses, for each fact the text names:
   - `identity_provider`: where people sign in, such as Okta or Google Workspace.
   - `device_management`: what manages laptops, such as Jamf, Kandji or Intune.
   - `cloud_provider`: where production runs, such as AWS, Google Cloud or Azure.
   - `code_host`: where source code lives, such as GitHub or GitLab.
   - `ticketing`: where work is tracked, such as Jira or Linear.

   Read them from `connections__comp__list_vendors` (each vendor's `integration` is its tool key)
   and the person's request. When the workspace has no tool for a fact, the value is `none`.
4. Fill in the text. Replace `{{company}}` with the workspace's name and each `{{<fact>}}` with the
   tool's name as people write it ("Google Workspace", not `google-workspace`). For a `none`
   fact, rewrite the sentences that name it so they describe what the company does without that
   tool; never leave a placeholder or invent a tool. Keep the template's structure and numbered
   rules; change a rule only where the person or the workspace's facts call for it.
5. Save it with `connections__comp__draft_policy_version`:

   ```json
   {
     "policy_id": "pol_…",
     "body": "# Access Control Policy\n\n…",
     "facts": { "identity_provider": "okta" }
   }
   ```

   `facts` holds every fact the text names, and only those, each a tool key (`okta`,
   `google-workspace`, `microsoft-entra`, `jamf`, `kandji`, `intune`, `aws`, `gcp`, `azure`,
   `vercel`, `github`, `gitlab`, `bitbucket`, `jira`, `linear`) or `none`. Publishing copies them
   to the policy, and Comp AI compares them with the tools the workspace uses: when they stop
   matching, it opens a task and drafts the change. A fact you leave out is never checked.
6. Tell the person, in one or two sentences, which policy you drafted, from which template, and
   that its approver publishes it.

## Rules

- Write the whole policy in `body`, in Markdown, starting with `# <policy name>`.
- Write plainly: short sentences, one rule per numbered line, "must" only for real requirements.
- Don't add legal notices, disclaimers or a version table: Comp AI keeps versions and approvals.
- Never put secrets, personal data or customer names in a policy.
