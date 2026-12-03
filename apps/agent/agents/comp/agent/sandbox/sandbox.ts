import { installAgentBrowser } from "@agent-browser/eve/sandbox";
import { defineSandbox, DefaultSandbox } from "eve/sandbox";
import type { SandboxSession } from "eve/sandbox";
import { installBun } from "../../../../shared/bun-sandbox.ts";

async function prepare(sandbox: SandboxSession) {
  // Docker builds these dependencies in cached layers. Vercel captures them in its snapshot.
  const prebuilt = await sandbox.run({ command: "test -f /usr/local/share/comp-browser-runtime" });

  if (prebuilt.exitCode === 0) return;

  await installAgentBrowser(sandbox, {
    installSpec: "agent-browser@0.45.0",
    installBrowser: false,
    installSystemDependencies: true,
  });

  const result = await sandbox.run({
    command:
      installBun +
      "\ncd /workspace/browser && bun install --frozen-lockfile && cd /workspace/website && bun install --frozen-lockfile && if [ $(uname -m) = aarch64 ]; then bun --bun node_modules/playwright-core/cli.js install --with-deps chromium; bun -e \"import { chromium } from 'playwright-core'; console.log(chromium.executablePath())\" > /workspace/browser/executable; test -s /workspace/browser/executable; else agent-browser install; fi",
  });

  if (result.exitCode !== 0)
    throw new Error("Website sandbox preparation failed: " + result.stderr);
}

export const environment = DefaultSandbox.environment({
  prepare,
});

export default defineSandbox(() => environment.open());
