# Measure, document, retire

Status: done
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

## Comments

Done. Phase 2: click-to-paint 511 → 24 ms, tab switch 340 → 54 ms, 5.4 → 28.8 fps. Native mode paints locally (no frames cross the network). The relay stays: it carries the native browser's CDP and the sandbox SOCKS path, so no retirement ADR. Docs: ADR 0047, 0049, AGENTS.md, docs/browser-agent.md.

Native (phase 3), measured with `apps/agent/scripts/native-e2e.ts`: agent click round trip 17 ms median (sandbox before: 261 ms action round trip), connect 210 ms, screenshot 53 ms, new tab 130 ms; person's click to paint 34 ms (two frames, local, no network); tab switch 33 ms (two frames, no reload).
