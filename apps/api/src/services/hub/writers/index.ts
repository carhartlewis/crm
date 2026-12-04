import type { TaskOp } from "@comp/compliance/tasks";
import type { SourceKind } from "@comp/core/compliance";
import { pgSourceReaders } from "../sources.ts";
import type { DbTx } from "../../txid.ts";
import { type RecomputeTarget, recomputeControls } from "./control-state.ts";
import { syncSignalProofs } from "./evidence.ts";
import { ensureRiskForSource, type HubRiskInput } from "./risks.ts";
import { writeScoreDay } from "./score.ts";
import type { WriteScope } from "./scope.ts";
import { refreshKind, refreshSource } from "./signals.ts";
import { applyTaskOps } from "./tasks.ts";
import { syncTrustClaims } from "./trust.ts";

export type { WriteScope } from "./scope.ts";

/**
 * The hub writers a listener reaches through `ctx.writers` (ADR 0054, spec 5.6, 8.3): the only
 * code that writes signals, signal proofs, derived control and evidence columns, hub tasks, hub
 * risks, trust claims and score days. Each writer locks the rows it recomputes before it reads.
 */
export interface HubWriters {
  readonly signals: {
    readonly refresh: (scope: WriteScope, kind: SourceKind, sourceId: string) => Promise<number>;
    readonly refreshKind: (scope: WriteScope, kind: SourceKind) => Promise<number>;
  };
  readonly evidence: {
    readonly sync: (scope: WriteScope, signalId: string) => ReturnType<typeof syncSignalProofs>;
  };
  readonly controlState: {
    readonly recompute: (scope: WriteScope, target: RecomputeTarget) => Promise<readonly string[]>;
  };
  readonly tasks: {
    readonly apply: (scope: WriteScope, ops: readonly TaskOp[]) => ReturnType<typeof applyTaskOps>;
  };
  readonly risks: {
    readonly ensureForSource: (
      scope: WriteScope,
      input: HubRiskInput,
    ) => ReturnType<typeof ensureRiskForSource>;
  };
  readonly trust: {
    /** Brings the workspace's claims and the site's staleness up to date; the lost claims' ids. */
    readonly sync: (scope: WriteScope) => Promise<readonly string[]>;
  };
  readonly score: {
    readonly writeDay: (
      scope: WriteScope,
      day: string,
      frameworkIds?: readonly string[],
    ) => Promise<number>;
  };
}

/** The writers bound to one transaction. */
export function hubWriters(tx: DbTx): HubWriters {
  return {
    signals: {
      refresh: async (scope, kind, sourceId) =>
        (await refreshSource(tx, scope, readersAt(scope), kind, sourceId)).length,
      refreshKind: (scope, kind) => refreshKind(tx, scope, readersAt(scope), kind),
    },
    evidence: { sync: (scope, signalId) => syncSignalProofs(tx, scope, signalId) },
    controlState: { recompute: (scope, target) => recomputeControls(tx, scope, target) },
    tasks: { apply: (scope, ops) => applyTaskOps(tx, scope, ops) },
    risks: { ensureForSource: (scope, input) => ensureRiskForSource(tx, scope, input) },
    trust: { sync: (scope) => syncTrustClaims(tx, scope) },
    score: {
      writeDay: (scope, day, frameworkIds) => writeScoreDay(tx, scope, day, frameworkIds),
    },
  };
}

/** Readers that see the scope's time, so a delivery reads one consistent "now". */
function readersAt(scope: WriteScope) {
  return pgSourceReaders(() => scope.now);
}
