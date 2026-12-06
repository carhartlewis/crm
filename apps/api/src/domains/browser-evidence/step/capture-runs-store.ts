import { Context, Effect, Layer } from "effect";
import type { StoreError } from "../../../platform/failures.ts";
import { Postgres } from "../../../platform/postgres.ts";
import { pgCaptureRunsStore } from "./capture-runs-store-pg.ts";

/**
 * The port for the workflow steps that wait for a sign-in (ADR 0058): a step that found its
 * sign-in lost waits with `resume_state.signinId`. `capture-runs-store-pg.ts` is the Postgres
 * adapter.
 */
export interface CaptureRunsStoreService {
  /** Sets due the waiting steps of this sign-in; the runs they belong to. */
  readonly wakeSteps: (
    workspaceId: string,
    signinId: string,
  ) => Effect.Effect<readonly string[], StoreError>;
  /** Sets one waiting step due; whether it was waiting. */
  readonly wakeStep: (runId: string, nodeKey: string) => Effect.Effect<boolean, StoreError>;
}

export class CaptureRunsStore extends Context.Service<CaptureRunsStore, CaptureRunsStoreService>()(
  "@comp/api/browser-evidence/CaptureRunsStore",
) {
  /** The Postgres adapter; needs `Postgres`. */
  static readonly layer = Layer.effect(
    CaptureRunsStore,
    Effect.gen(function* () {
      return pgCaptureRunsStore(yield* Postgres);
    }),
  );
}
