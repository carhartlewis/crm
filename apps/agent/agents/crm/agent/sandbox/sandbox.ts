import { defineSandbox, DefaultSandbox } from "eve/sandbox";
import type { SandboxSession } from "eve/sandbox";
import { installBun } from "../../../../shared/bun-sandbox.ts";

async function prepare(sandbox: SandboxSession) {
  const result = await sandbox.run({
    command:
      installBun +
      "\ncd /workspace/website && bun install --frozen-lockfile && if [ $(uname -m) = aarch64 ]; then bun --bun node_modules/playwright-core/cli.js install --with-deps chromium --only-shell; fi",
  });

  if (result.exitCode !== 0)
    throw new Error("Website sandbox preparation failed: " + result.stderr);
}

export const environment = DefaultSandbox.environment({
  prepare,
});

export default defineSandbox(() => environment.open());
