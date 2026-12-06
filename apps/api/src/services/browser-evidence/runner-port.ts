import { type NetworkPolicy, Sandbox } from "@vercel/sandbox";
import { Config, Context, Effect, Layer, Option, Redacted } from "effect";
import { Kv } from "../Kv.ts";
import {
  createSandboxCaptureRunner,
  RUNNER_RUNTIME,
  type RunnerNetwork,
  type RunnerSdk,
  unavailableCaptureRunner,
} from "./browser-runner.ts";
import type { CaptureRunner } from "./contracts.ts";
import { PageJudgePort } from "./page-judge-live.ts";

/**
 * The browser runner as an Effect service (ADR 0058). With the team's sandbox credentials (the
 * same ones scans use) it runs captures in Vercel Sandbox; without them every run fails with
 * `runner_unavailable`. Tests provide `CaptureRunnerPort.of(createFixtureCaptureRunner(...))`.
 */

const policyOf = (policy: RunnerNetwork): NetworkPolicy =>
  policy === "deny-all" ? "deny-all" : { allow: [...policy.allow] };

/** `@vercel/sandbox` as the runner's `RunnerSdk`: the exact host list or `deny-all`, never all. */
export function vercelRunnerSdk(credentials: {
  readonly token: string;
  readonly teamId: string;
  readonly projectId: string;
}): RunnerSdk {
  return {
    create: async (params) => {
      const common = {
        ...credentials,
        resources: { vcpus: 2 },
        timeout: params.timeoutMs,
        networkPolicy: policyOf(params.network),
        persistent: false as const,
      };

      const sandbox = await Sandbox.create(
        params.snapshotId
          ? { ...common, source: { type: "snapshot" as const, snapshotId: params.snapshotId } }
          : { ...common, runtime: RUNNER_RUNTIME },
      );

      return {
        writeFiles: (files) =>
          sandbox.writeFiles(files.map((file) => ({ path: file.path, content: file.content }))),
        runCommand: async (command) => {
          const finished = await sandbox.runCommand({
            cmd: command.cmd,
            args: [...command.args],
            sudo: command.sudo,
            signal: command.signal,
          });

          return { exitCode: finished.exitCode };
        },
        readFile: async (path) => {
          const bytes = await sandbox.readFileToBuffer({ path });

          return bytes ? new Uint8Array(bytes) : null;
        },
        updateNetworkPolicy: async (policy) => {
          await sandbox.updateNetworkPolicy(policyOf(policy));
        },
        snapshot: async (expirationMs) =>
          (await sandbox.snapshot({ expiration: expirationMs })).snapshotId,
        stop: async () => {
          await sandbox.stop();
        },
      };
    },
  };
}

const RunnerConfig = Config.all({
  token: Config.option(Config.Redacted("VERCEL_TOKEN")),
  teamId: Config.option(Config.NonEmptyString("VERCEL_TEAM_ID")),
  projectId: Config.option(Config.NonEmptyString("VERCEL_PROJECT_ID")),
  region: Config.String("SCAN_SANDBOX_REGION").pipe(Config.withDefault("iad1")),
});

export class CaptureRunnerPort extends Context.Service<CaptureRunnerPort, CaptureRunner>()(
  "@comp/api/services/CaptureRunnerPort",
) {
  static readonly layer = Layer.effect(
    CaptureRunnerPort,
    Effect.gen(function* () {
      const config = yield* RunnerConfig;
      const kv = yield* Kv;
      const judge = yield* PageJudgePort;

      if (
        Option.isNone(config.token) ||
        Option.isNone(config.teamId) ||
        Option.isNone(config.projectId)
      )
        return unavailableCaptureRunner;

      return createSandboxCaptureRunner({
        judge,
        sdk: vercelRunnerSdk({
          token: Redacted.value(config.token.value),
          teamId: config.teamId.value,
          projectId: config.projectId.value,
        }),
        snapshots: {
          get: (name) => kv.get(`capture:base:${name}`),
          set: (name, snapshotId, ttlSeconds) =>
            kv.set(`capture:base:${name}`, snapshotId, ttlSeconds),
        },
        region: config.region,
      });
    }),
  ).pipe(Layer.provide([Kv.layer, PageJudgePort.layer]));
}
