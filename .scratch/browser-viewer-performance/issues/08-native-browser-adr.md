# ADR 0046: native browser in the desktop app

Status: done
Type: grilling
Blocked by: 01

## Question

Should the desktop app show a chat's browser as a native Chromium view driven by the agent over
CDP, as T3 Code does, instead of the sandbox browser and the network relay?

## To settle in the ADR

- **`WebContentsView` vs `<webview>`.** Our checklist forbids `<webview>`
  (`apps/desktop/src/main.ts` `will-attach-webview`, AGENTS.md). Recommended: `WebContentsView`
  owned by main, with the overlay rule (a still while something covers the pane).
- **Partition:** persistent per member and workspace (`persist:browser-<user>-<workspace>`), its
  sign-ins, clearing them, and Chrome import as the one-time fill.
- **Network guard:** a loopback proxy in main that applies `resolveRelayTarget`, so pages can't
  reach private, local or metadata addresses, and DNS rebinding is closed.
- **Which browser a chat uses:** native when the chat is open in the desktop app; the sandbox
  browser for web chats. What happens when you move a chat between them (cookies don't follow; a
  notice).
- **The agent's path:** agent-browser `connect` to a CDP endpoint in the worker, tunnelled over
  the relay socket. Its security: main exposes only the tab's debugger, answers browser-level
  methods itself, and refuses `Browser.close`, `Target.createBrowserContext` and file or
  download paths.
- **What a prompt-injected page can now reach** on the person's machine compared with today, and
  why the guard and isolation cover it.
- **The relay's future** for desktop chats.

## Answer

Write ADR 0046, link it from docs/adr/README.md, and update tickets 09–11 with what it decides.

## Comments

Done: ADR 0049 (0046 and 0048 were taken). Decided `<webview>` like T3 instead of WebContentsView: menus draw over the page, no overlay rule.
