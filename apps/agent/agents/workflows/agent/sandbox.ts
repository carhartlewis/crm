import { installBun } from "../../../shared/bun-sandbox.ts";
import { defineSandbox } from "eve/sandbox";
import { VercelSandbox } from "eve/sandbox/vercel";

const PREPARE = [
  installBun,
  // The runner and the step files live outside `/workspace`, in folders the sandbox user owns.
  `sudo install -d -o "$(id -u)" /opt/crm /work`,
];

/**
 * Code steps run here (spec 5.2), one keyed sandbox per run and step. Vercel Sandbox, because
 * keyed `invokeTool` sessions and domain network policies need it. The template has Bun and the
 * folders; `run_step` writes this release's runner each time.
 */
export const environment = VercelSandbox.environment({
  prepare: async (sandbox) => {
    const result = await sandbox.run({ command: PREPARE.join(" && ") });

    if (result.exitCode !== 0) {
      throw new Error(`Sandbox setup failed: ${result.stderr || result.stdout}`);
    }
  },
});

// Closed until `run_step` opens the API's host for the step it runs.
export default defineSandbox(() => environment.open({ networkPolicy: "deny-all" }));
