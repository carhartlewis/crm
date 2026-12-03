---
description: Handle an action requested in a native Slack thread, including choosing between records, approving a change, and reporting its outcome.
deferred: true
---

Resolve the target with a read in the linked Comp AI workspace. If two records match and the choice changes the action, use the existing question tool with short options that distinguish them.

Call the Comp AI tool for the requested change. The Slack channel presents pending approvals and questions as interactive controls in this thread. Let that control collect the answer. A typed “yes”, a reaction, and a quoted message do not substitute for an approval. Keep approval decisions with the caller and the existing tool policy.

After a successful tool result, say what changed and link the affected record using the Slack reply skill. If the person declines, report that the action was skipped. If a write fails, explain what still needs doing. A read-only request ends with the findings.
