import { Context, Effect, Layer } from "effect";
import type { StoreError } from "../../../platform/failures.ts";
import { Postgres } from "../../../platform/postgres.ts";
import type { CaptureRunFailure } from "../contracts.ts";
import { pgDesktopJobs } from "./desktop-jobs-store-pg.ts";

/**
 * The port for desktop capture jobs (ADR 0058): one job per step run of a sign-in whose captures
 * run in its owner's desktop app. `desktop-jobs-store-pg.ts` is the Postgres adapter.
 */

export type DesktopJobStatus = "pending" | "done" | "failed";

export interface DesktopJob {
  readonly id: string;
  readonly workspaceId: string;
  readonly signinId: string;
  readonly ownerUserId: string;
  readonly runId: string;
  readonly nodeKey: string;
  readonly url: string;
  readonly expectText: string | null;
  readonly account: string | null;
  readonly fullPage: boolean;
  readonly status: DesktopJobStatus;
  readonly failure: Exclude<CaptureRunFailure, "runner_unavailable" | "judge_unavailable"> | null;
  readonly error: string | null;
  readonly captureId: string | null;
}

export type NewDesktopJob = Omit<DesktopJob, "id" | "status" | "failure" | "error" | "captureId">;

type Call<A> = Effect.Effect<A, StoreError>;

export interface DesktopJobStoreService {
  /** The step run's job, made once: a retry of the step finds the same one. */
  readonly ensure: (job: NewDesktopJob) => Call<DesktopJob>;
  readonly forStep: (runId: string, nodeKey: string) => Call<DesktopJob | null>;
  readonly get: (workspaceId: string, id: string) => Call<DesktopJob | null>;
  /** The member's pending jobs in the workspace, with their sign-ins' sites and labels. */
  readonly pendingFor: (
    workspaceId: string,
    userId: string,
  ) => Call<
    readonly (DesktopJob & { readonly sites: readonly string[]; readonly label: string })[]
  >;
  /** Finishes a pending job; false when it was not pending any more. */
  readonly finish: (
    id: string,
    patch: Pick<DesktopJob, "status" | "failure" | "error" | "captureId">,
  ) => Call<boolean>;
  /** Puts a failed job back in the queue, such as after its sign-in was saved again. */
  readonly retry: (id: string) => Call<void>;
  /** The member a device's person is; null when the person has no member account. */
  readonly memberOf: (workspaceId: string, personId: string) => Call<string | null>;
  /** A sign-in's sites. */
  readonly sitesOf: (signinId: string) => Call<readonly string[]>;
  /** What the job's step captures for: its proof summary, or null. */
  readonly purposeOf: (runId: string, nodeKey: string) => Call<string | null>;
}

export class DesktopJobStore extends Context.Service<DesktopJobStore, DesktopJobStoreService>()(
  "@comp/api/browser-evidence/DesktopJobStore",
) {
  /** The Postgres adapter; needs `Postgres`. */
  static readonly layer = Layer.effect(
    DesktopJobStore,
    Effect.gen(function* () {
      return pgDesktopJobs(yield* Postgres);
    }),
  );
}
