import type { TaskOp } from "@comp/compliance/tasks";
import type { SourceKind } from "@comp/core/compliance";
import type { TallyKey } from "@comp/core/events/listener";
import { Effect } from "effect";
import type { StoreError } from "../../../platform/failures.ts";
import type { DbTx } from "../../../platform/txid.ts";
import { pgSourceReaders } from "../sources-pg.ts";
import { writeTaskWords } from "./columns/task-columns-pg.ts";
import { type RecomputeTarget, recomputeControls } from "./control-state-pg.ts";
import { type ProofSync, syncSignalProofs } from "./evidence-pg.ts";
import { ensureRiskForSource, type HubRiskInput } from "./risks-pg.ts";
import { writeScoreDay } from "./score-pg.ts";
import type { WriteScope } from "./emit-pg.ts";
import { refreshKind, refreshSource } from "./signals-pg.ts";
import { applyTaskOps, type TaskWrites } from "./tasks-pg.ts";
import { syncTrustClaims } from "./trust-pg.ts";

export type { WriteScope } from "./emit-pg.ts";

/**
 * The hub writers a listener reaches through `ctx.writers` (ADR 0054, spec 5.6, 8.3): the only
 * code that writes signals, signal proofs, derived control and evidence columns, hub tasks, hub
 * risks, trust claims and score days. Each writer locks the rows it recomputes before it reads.
 * Each write is an effect that fails with the `StoreError` of its statement (ADR 0062).
 */
export interface HubWriters {
  readonly signals: {
    readonly refresh: (
      scope: WriteScope,
      kind: SourceKind,
      sourceId: string,
    ) => Effect.Effect<number, StoreError>;
    readonly refreshKind: (
      scope: WriteScope,
      kind: SourceKind,
    ) => Effect.Effect<number, StoreError>;
  };
  readonly evidence: {
    readonly sync: (scope: WriteScope, signalId: string) => Effect.Effect<ProofSync, StoreError>;
  };
  readonly controlState: {
    readonly recompute: (
      scope: WriteScope,
      target: RecomputeTarget,
    ) => Effect.Effect<readonly string[], StoreError>;
  };
  readonly tasks: {
    readonly apply: (
      scope: WriteScope,
      ops: readonly TaskOp[],
    ) => Effect.Effect<TaskWrites, StoreError>;
    /** Writes the agent's words for an open task, for the items they were written for. */
    readonly words: (
      scope: WriteScope,
      taskId: string,
      words: { readonly title: string; readonly description: string; readonly basis: string },
    ) => Effect.Effect<void, StoreError>;
  };
  readonly risks: {
    readonly ensureForSource: (
      scope: WriteScope,
      input: HubRiskInput,
    ) => Effect.Effect<{ readonly riskId: string; readonly created: boolean }, StoreError>;
  };
  readonly trust: {
    /** Brings the workspace's claims and the site's staleness up to date; the lost claims' ids. */
    readonly sync: (scope: WriteScope) => Effect.Effect<readonly string[], StoreError>;
  };
  readonly score: {
    readonly writeDay: (
      scope: WriteScope,
      day: string,
      frameworkIds?: readonly string[],
    ) => Effect.Effect<number, StoreError>;
  };
}

/** Counts rows for a check run's summary (ADR 0057); a no-op where nothing reads it. */
export type Tally = (key: TallyKey, n?: number) => void;

const ignore: Tally = () => undefined;

/** Counts a write's result once it succeeds. */
const counted = <A, E>(write: Effect.Effect<A, E>, count: (result: A) => void) =>
  write.pipe(Effect.tap((result) => Effect.sync(() => count(result))));

/** The writers bound to one transaction; each counts the rows it changed through `tally`. */
export function hubWriters(tx: DbTx, tally: Tally = ignore): HubWriters {
  return {
    signals: {
      refresh: (scope, kind, sourceId) =>
        counted(
          refreshSource(tx, scope, readersAt(scope), kind, sourceId).pipe(
            Effect.map((rows) => rows.length),
          ),
          (n) => tally("signals", n),
        ),
      refreshKind: (scope, kind) =>
        counted(refreshKind(tx, scope, readersAt(scope), kind), (n) => tally("signals", n)),
    },
    evidence: {
      sync: (scope, signalId) =>
        counted(syncSignalProofs(tx, scope, signalId), (sync) => {
          if (sync.kind === "proved") tally("proofs_added", sync.added);

          if (sync.kind !== "kept") tally("proofs_revoked", sync.revoked);
        }),
    },
    controlState: {
      recompute: (scope, target) =>
        counted(recomputeControls(tx, scope, target), (changed) =>
          tally("control_states", changed.length),
        ),
    },
    tasks: {
      words: (_scope, taskId, words) => writeTaskWords(tx, taskId, words),
      apply: (scope, ops) =>
        counted(applyTaskOps(tx, scope, ops), (writes) => {
          tally("tasks_opened", writes.opened);
          tally("tasks_closed", writes.closed);
        }),
    },
    risks: {
      ensureForSource: (scope, input) =>
        counted(ensureRiskForSource(tx, scope, input), (risk) => {
          if (risk.created) tally("risks", 1);
        }),
    },
    trust: {
      sync: (scope) => counted(syncTrustClaims(tx, scope), (lost) => tally("claims", lost.length)),
    },
    score: {
      writeDay: (scope, day, frameworkIds) =>
        counted(writeScoreDay(tx, scope, day, frameworkIds), (n) => tally("scores", n)),
    },
  };
}

/** Readers that see the scope's time, so a delivery reads one consistent "now". */
function readersAt(scope: WriteScope) {
  return pgSourceReaders(() => scope.now);
}
