import { awsScanNetwork } from "./aws-network.ts";
import { type RawScanOutput } from "./findings.ts";
import {
  SCAN_PATHS,
  SCAN_RUNTIME,
  SCAN_SETUP,
  scanBaseName,
  scanCommand,
  scanEnvironment,
  SETUP_HOSTS,
} from "./prowler.ts";
import { type ScanRunner, ScanRunnerError } from "./runner.ts";

/**
 * `ScanRunner` on Vercel Sandbox (spec 9.1.5), ported from comp-neo's
 * `packages/cloud-scans/src/full-sandboxes.ts`. One sandbox per scan, with 2 vCPUs and a timeout
 * of 60 minutes, from a base snapshot with the pinned Prowler. Only the base build reaches PyPI,
 * and it has no credential. A scan sandbox reaches only the provider's exact hosts while Prowler
 * runs, and no host after: the worker reads the output files out, and the sandbox never reaches
 * the Comp AI API.
 *
 * `SandboxSdk` is the slice of `@vercel/sandbox`'s `Sandbox` this runner uses, so the API passes
 * `Sandbox` itself and tests pass a fake.
 */

export type SandboxNetworkPolicy = "deny-all" | { readonly allow: readonly string[] };

export interface SandboxHandle {
  runCommand(params: {
    readonly cmd: string;
    readonly args: string[];
    readonly env?: Record<string, string>;
    readonly sudo?: boolean;
    readonly signal?: AbortSignal;
  }): Promise<{ readonly exitCode: number | null }>;
  readFileToBuffer(
    file: { readonly path: string },
    opts?: { readonly signal?: AbortSignal },
  ): Promise<Uint8Array | null>;
  updateNetworkPolicy(
    policy: SandboxNetworkPolicy,
    opts?: { readonly signal?: AbortSignal },
  ): Promise<object | string>;
  snapshot(opts?: {
    readonly expiration?: number;
    readonly signal?: AbortSignal;
  }): Promise<{ readonly snapshotId: string }>;
  stop(opts?: { readonly signal?: AbortSignal }): Promise<object>;
}

export interface SandboxCreate {
  readonly runtime?: string;
  readonly source?: { readonly type: "snapshot"; readonly snapshotId: string };
  readonly resources: { readonly vcpus: number };
  readonly timeout: number;
  readonly networkPolicy: SandboxNetworkPolicy;
  readonly persistent: false;
  readonly signal?: AbortSignal;
}

export interface SandboxSdk {
  readonly create: (params: SandboxCreate) => Promise<SandboxHandle>;
}

/** Where the base snapshot's id lives between scans (Redis in the API). */
export interface SnapshotStore {
  readonly get: (name: string) => Promise<string | null>;
  readonly set: (name: string, snapshotId: string, ttlSeconds: number) => Promise<void>;
}

export interface VercelRunnerConfig {
  readonly sdk: SandboxSdk;
  readonly snapshots: SnapshotStore;
  /** The sandbox region, part of the base's name. */
  readonly region: string;
  readonly rebuild?: string | undefined;
  readonly now?: () => number;
}

const MINUTE_MS = 60_000;

/** A scan sandbox's lifetime (spec 9.1.5). */
export const SCAN_TIMEOUT_MS = 60 * MINUTE_MS;

const BUILD_TIMEOUT_MS = 30 * MINUTE_MS;

const CALL_TIMEOUT_MS = 2 * MINUTE_MS;

/** How long a base snapshot lives, and how long its id is kept. */
const BASE_TTL_MS = 14 * 24 * 60 * MINUTE_MS;

/** The most bytes read of one output file. */
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

const VCPUS = 2;

const text = (bytes: Uint8Array | null) => (bytes ? new TextDecoder().decode(bytes) : "");

export function createVercelRunner(config: VercelRunnerConfig): ScanRunner {
  const now = config.now ?? Date.now;
  const baseName = scanBaseName({ sandboxRegion: config.region, rebuild: config.rebuild });

  /** Builds the base: the setup steps, then a snapshot (which stops the sandbox). */
  async function buildBase() {
    const sandbox = await config.sdk.create({
      runtime: SCAN_RUNTIME,
      resources: { vcpus: VCPUS },
      timeout: BUILD_TIMEOUT_MS,
      networkPolicy: { allow: SETUP_HOSTS },
      persistent: false,
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });

    try {
      for (const step of SCAN_SETUP) {
        // oxlint-disable-next-line no-await-in-loop -- each step needs the one before.
        const result = await sandbox.runCommand({
          cmd: "bash",
          args: ["-c", step.script],
          sudo: step.sudo,
          signal: AbortSignal.timeout(BUILD_TIMEOUT_MS),
        });

        if (result.exitCode !== 0) {
          throw new ScanRunnerError("internal", `The scan base step "${step.name}" failed.`);
        }
      }

      await sandbox.updateNetworkPolicy("deny-all", {
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });

      const { snapshotId } = await sandbox.snapshot({
        expiration: BASE_TTL_MS,
        signal: AbortSignal.timeout(BUILD_TIMEOUT_MS),
      });

      await config.snapshots.set(baseName, snapshotId, Math.floor(BASE_TTL_MS / 1000) - 3600);

      return snapshotId;
    } catch (cause) {
      await sandbox.stop({ signal: AbortSignal.timeout(CALL_TIMEOUT_MS) }).catch(() => undefined);

      throw cause;
    }
  }

  async function base() {
    return (await config.snapshots.get(baseName)) ?? (await buildBase());
  }

  return {
    run: async (scan) => {
      const remaining = scan.deadline.getTime() - now();

      if (remaining <= MINUTE_MS) {
        throw new ScanRunnerError("timeout", "The scan's credentials expire before it can run.");
      }

      const snapshotId = await base();
      const network = awsScanNetwork(scan.target.accountId, scan.target.regions);

      const sandbox = await config.sdk.create({
        source: { type: "snapshot", snapshotId },
        resources: { vcpus: VCPUS },
        timeout: Math.min(SCAN_TIMEOUT_MS, remaining),
        networkPolicy: network,
        persistent: false,
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });

      try {
        const command = scanCommand(scan.target);

        const signal = AbortSignal.any([
          AbortSignal.timeout(Math.min(SCAN_TIMEOUT_MS, remaining) - MINUTE_MS),
          ...(scan.signal ? [scan.signal] : []),
        ]);

        try {
          await sandbox.runCommand({
            cmd: command.cmd,
            args: [...command.args],
            env: scanEnvironment(scan.target, scan.credentials),
            signal,
          });
        } catch (cause) {
          if (signal.aborted) throw new ScanRunnerError("timeout", "The scan ran out of time.");

          throw cause;
        }

        // After the scan the sandbox reaches no host; the worker reads what it wrote.
        await sandbox.updateNetworkPolicy("deny-all", {
          signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
        });

        const read = async (path: string) => {
          const bytes = await sandbox.readFileToBuffer(
            { path },
            { signal: AbortSignal.timeout(CALL_TIMEOUT_MS) },
          );

          if (bytes && bytes.byteLength > MAX_OUTPUT_BYTES) {
            throw new ScanRunnerError("output_invalid", "The scan wrote more output than it may.");
          }

          return bytes;
        };

        const done = await read(SCAN_PATHS.done);

        if (!done) throw new ScanRunnerError("output_invalid", "The scan did not finish.");

        const output: RawScanOutput = {
          exitCode: Number.parseInt(text(await read(SCAN_PATHS.exit)).trim() || "1", 10),
          coverageComplete: (await read(SCAN_PATHS.coverage)) !== null,
          findings: text(await read(SCAN_PATHS.findings)),
          passes: text(await read(SCAN_PATHS.passes)),
          summary: text(await read(SCAN_PATHS.summary)),
        };

        return output;
      } finally {
        await sandbox.stop({ signal: AbortSignal.timeout(CALL_TIMEOUT_MS) }).catch(() => undefined);
      }
    },
  };
}
