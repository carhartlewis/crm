import { defineSkill } from "eve/skills";
import rules from "./website-rules.md" with { type: "text" };

export default defineSkill({
  description: "Apply Comp AI engineering and interaction rules when building end-user websites.",
  content: `Use Bun for installs, scripts, scaffolding and tests. Begin in /workspace/website. The starter uses TanStack Start's SSR build. Apply the React, routing, data, typography, motion, layout, accessibility and verification rules in references/engineering.md to generated code. Comp AI-only infrastructure and route names describe the host product. Use the customer's branding throughout.
Derive values during render, handle writes in events and mutations, reset by key, and subscribe to browser state with useSyncExternalStore. Load data in routes before rendering. Avoid direct effect hooks. Read the bundled reference for the complete rules.
Run bun run check in /workspace/website for the built SSR and browser checks. Use the sandbox shell to run additional interaction checks on loopback. Inspect the initial HTML, then exercise links and forms by accessible role in Playwright at phone and desktop widths. Check console errors, hydration, overflow and image decoding. The starter includes Playwright Core and a prepared Chromium browser. On ARM64 call chromium.launch() from playwright-core. On x64 use the executablePath and args supplied by @sparticuz/chromium. For PDFs use Chromium's page.pdf after fonts and images settle, then verify the actual file opens before publishing.`,
  files: { "references/engineering.md": rules },
});
