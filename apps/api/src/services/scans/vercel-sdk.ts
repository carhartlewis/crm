import { type NetworkPolicy, Sandbox } from "@vercel/sandbox";
import type { SandboxNetworkPolicy, SandboxSdk } from "./vercel-runner.ts";

/**
 * `@vercel/sandbox` as the runner's `SandboxSdk` (spec 9.1.5), with the team's own credentials.
 * Only the slice the runner uses is passed through; the policy is the exact host list or
 * `deny-all`, never `allow-all`.
 */

const policyOf = (policy: SandboxNetworkPolicy): NetworkPolicy =>
  policy === "deny-all" ? "deny-all" : { allow: [...policy.allow] };

export function vercelSandboxSdk(credentials: {
  readonly token: string;
  readonly teamId: string;
  readonly projectId: string;
}): SandboxSdk {
  return {
    create: async (params) => {
      const common = {
        token: credentials.token,
        teamId: credentials.teamId,
        projectId: credentials.projectId,
        resources: params.resources,
        timeout: params.timeout,
        networkPolicy: policyOf(params.networkPolicy),
        persistent: params.persistent,
        signal: params.signal,
      };

      // A scan starts from the base snapshot; only the base's build names a runtime.
      const sandbox = await Sandbox.create(
        params.source
          ? { ...common, source: params.source }
          : { ...common, runtime: params.runtime },
      );

      return {
        runCommand: async (command) => {
          const finished = await sandbox.runCommand({
            cmd: command.cmd,
            args: command.args,
            env: command.env,
            sudo: command.sudo,
            signal: command.signal,
          });

          return { exitCode: finished.exitCode };
        },
        readFileToBuffer: async (file, opts) => {
          const bytes = await sandbox.readFileToBuffer({ path: file.path }, { ...opts });

          return bytes ? new Uint8Array(bytes) : null;
        },
        updateNetworkPolicy: (policy, opts) =>
          sandbox.updateNetworkPolicy(policyOf(policy), { ...opts }),
        snapshot: async (opts) => {
          const snapshot = await sandbox.snapshot({ ...opts });

          return { snapshotId: snapshot.snapshotId };
        },
        stop: (opts) => sandbox.stop({ ...opts }),
      };
    },
  };
}
