import { installBun } from "../../../shared/bun-sandbox.ts";
import { DefaultSandbox, defineSandbox, type SandboxSession } from "eve/sandbox";
import { VercelSandbox } from "eve/sandbox/vercel";

export const localWorkflows = process.env["EVE_DEV"] === "1";

const PREPARE = [
  installBun,
  // The runner and the step files live outside `/workspace`, in folders the sandbox user owns.
  `sudo install -d -o "$(id -u)" /opt/comp /work`,
];

async function prepare(sandbox: Pick<SandboxSession, "run">) {
  const result = await sandbox.run({ command: PREPARE.join(" && ") });

  if (result.exitCode !== 0) {
    throw new Error(`Sandbox setup failed: ${result.stderr || result.stdout}`);
  }
}

// Docker serves local steps over stdio. Deployed steps use Vercel's keyed sessions and domain policies.
export const environment = localWorkflows
  ? DefaultSandbox.environment({ prepare })
  : VercelSandbox.environment({ prepare });

export default defineSandbox(() => environment.open({ networkPolicy: "deny-all" }));
