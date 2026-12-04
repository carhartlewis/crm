# 0060: The chat agent runs on Claude Sonnet 5.5

**Status:** accepted (2026-12). Supersedes the model choice of
[0052](0052-browser-agent-steps-and-haiku.md); its batched browser steps stay.

## Context

ADR 0052 moved the chat agent from GLM 5.3 Fast to Claude Haiku 5.5 for quick, sure browser
steps. Evidence work (ADR 0058) asks more of the model: look around a system, work out where the
proof of each open item lives, collect it over several browser calls and attach each capture to
every item it supports. Haiku stopped after the first page: asked for a Google Workspace user
list, it collected four pages in one call and ended with "still open: audit logs and the MFA
setting for admins", and in evals it rarely went on to a second page. Adding page and domain
hints to its instructions made it follow the hints, not think.

## Decision

- The `comp` agent runs on `anthropic/claude-sonnet-5.5` through the AI Gateway, with the same
  provider as before and medium reasoning effort: at low effort Sonnet, like Haiku, wrapped up
  after the first page; at medium it plans where each item's proof lives and goes there.
- The instructions name no systems, pages or domains. The agent looks at the system first, then
  chooses the evidence domains from `list_evidence`'s overview of the workspace's domains, and
  works out where each item's proof lives.
- The chat-title hook keeps its own small model.

## Consequences

- A chat turn costs more and each step takes a little longer than on Haiku. Evidence work gains
  more than it loses: one turn collects what took several.
- If cost or speed matters more for plain chat later, a turn can choose its model; until then
  every turn uses Sonnet.
