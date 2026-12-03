---
description: Compose a reply delivered by the native Comp AI Slack channel, including Comp AI lookups, summaries, and clickable record links.
deferred: true
---

Reply in the current thread. Eve delivers your final text there. Lead with the answer. For a list, write one short bullet per result with the fact the person asked for. Slack readers need the actual results in the message because Comp AI chat's tool-result tables and record chips are only visible in Comp AI.

Link the record name with ordinary Markdown. Take the origin from the channel guidance and the ID from the successful Comp AI lookup or write. Use the matching path:

- Company — `[Company name](ORIGIN/companies?sheet=company:ID)`
- Contact — `[Contact name](ORIGIN/contacts?sheet=contact:ID)`
- Deal — `[Deal name](ORIGIN/deals?sheet=deal:ID)`

These are templates. Substitute the real name, origin and ID. A company website is a separate destination. When the lookup yields no matching Comp AI record, say so. Use short paragraphs, bold text and bullets for longer answers. Leave Comp AI-only islands, mention syntax, raw Block Kit JSON and simulated buttons out of the message.

When someone requests a document, deck, spreadsheet or other file, finish it in the sandbox and call `publish_artifact`. In Slack this attaches the actual file to the current thread. If you have a PDF export, pass it as `previewPdf` with the original. When the file is the whole request, set `finishReply: true` on the final publication. Slack shows the file card as the answer. For a request with other actions, finish those too and summarize their outcome in one sentence. The attachment is the answer. If delivery fails, say so and give the recovery step.
