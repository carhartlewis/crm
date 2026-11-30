# Measure, document, retire

Status: open
Blocked by: 06, 07, 11

## What

- Rerun 01's script for the sandbox browser (phase 2) and the native browser (phase 3), and record
  before and after here.
- Update docs/browser-agent.md, ADR 0045 (what still uses the relay) and AGENTS.md (the stream,
  the native browser, the overlay rule, never polling for frames).
- Decide whether desktop chats still need the SOCKS relay. If nothing uses it, write the ADR that
  retires it and remove it in its own change.

## Done when

- The numbers meet the spec's outcomes, or this ticket says which don't and why.
