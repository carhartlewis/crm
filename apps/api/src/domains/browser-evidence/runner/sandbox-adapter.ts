import type { Kv } from "@comp/core/kv";
import { type NetworkPolicy, Sandbox } from "@vercel/sandbox";
import { Effect } from "effect";
import { storeCall } from "../../../platform/failures.ts";
import { SandboxFailed } from "../errors.ts";
import type { RunnerNetwork, RunnerSdk, SandboxRunnerConfig } from "./browser-runner.ts";
import { RUNNER_RUNTIME } from "./capture-script.ts";

/**
 * `@vercel/sandbox` and Redis as the browser runner's seams (ADR 0058, ADR 0062): each SDK call
 * is one named effect that fails with `SandboxFailed`, and interrupting it aborts the call.
 */

const policyOf = (policy: RunnerNetwork): NetworkPolicy =>
  policy === "deny-all" ? "deny-all" : { allow: [...policy.allow] };

const sandboxCall = <A>(operation: string, call: (signal: AbortSignal) => PromiseLike<A>) =>
  Effect.tryPromise({
    try: (signal) => call(signal),
    catch: (cause) => new SandboxFailed({ operation, cause }),
  });

/** `@vercel/sandbox` as the runner's `RunnerSdk`: the exact host list or `deny-all`, never all. */
export function vercelRunnerSdk(credentials: {
  readonly token: string;
  readonly teamId: string;
  readonly projectId: string;
}): RunnerSdk {
  return {
    create: (params) =>
      sandboxCall("sandbox.create", () => {
        const common = {
          ...credentials,
          resources: { vcpus: 2 },
          timeout: params.timeoutMs,
          networkPolicy: policyOf(params.network),
          persistent: false as const,
        };

        return Sandbox.create(
          params.snapshotId
            ? { ...common, source: { type: "snapshot" as const, snapshotId: params.snapshotId } }
            : { ...common, runtime: RUNNER_RUNTIME },
        );
      }).pipe(
        Effect.map((sandbox) => ({
          writeFiles: (files) =>
            sandboxCall("sandbox.writeFiles", () =>
              sandbox.writeFiles(files.map((file) => ({ path: file.path, content: file.content }))),
            ),
          runCommand: (command) =>
            sandboxCall("sandbox.runCommand", async (signal) => {
              const finished = await sandbox.runCommand({
                cmd: command.cmd,
                args: [...command.args],
                sudo: command.sudo,
                signal,
              });

              return { exitCode: finished.exitCode };
            }),
          readFile: (path) =>
            sandboxCall("sandbox.readFile", async () => {
              const bytes = await sandbox.readFileToBuffer({ path });

              return bytes ? new Uint8Array(bytes) : null;
            }),
          updateNetworkPolicy: (policy) =>
            sandboxCall("sandbox.updateNetworkPolicy", async () => {
              await sandbox.updateNetworkPolicy(policyOf(policy));
            }),
          snapshot: (expirationMs) =>
            sandboxCall(
              "sandbox.snapshot",
              async () => (await sandbox.snapshot({ expiration: expirationMs })).snapshotId,
            ),
          stop: () =>
            sandboxCall("sandbox.stop", async () => {
              await sandbox.stop();
            }),
        })),
      ),
  };
}

/** The base snapshot's id in Redis, under `capture:base:<name>`. */
export function kvSnapshots(kv: Pick<Kv, "get" | "set">): SandboxRunnerConfig["snapshots"] {
  return {
    get: (name) => storeCall("captureRunner.snapshot", () => kv.get(`capture:base:${name}`)),
    set: (name, snapshotId, ttlSeconds) =>
      storeCall("captureRunner.saveSnapshot", () =>
        kv.set(`capture:base:${name}`, snapshotId, ttlSeconds),
      ),
  };
}
