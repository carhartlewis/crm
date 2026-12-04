import type { TaskOp } from "@comp/compliance/tasks";
import type { SourceKind } from "@comp/core/compliance";
import type { TallyKey } from "@comp/core/events/listener";
import { pgSourceReaders } from "../sources.ts";
import type { DbTx } from "../../txid.ts";
import { type RecomputeTarget, recomputeControls } from "./control-state.ts";
import { syncSignalProofs } from "./evidence.ts";
import { ensureRiskForSource, type HubRiskInput } from "./risks.ts";
import { writeScoreDay } from "./score.ts";
import type { WriteScope } from "./scope.ts";
import { refreshKind, refreshSource } from "./signals.ts";
import { writeTaskWords } from "./columns.ts";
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
    /** Writes the agent's words for an open task, for the items they were written for. */
    readonly words: (
      scope: WriteScope,
      taskId: string,
      words: { readonly title: string; readonly description: string; readonly basis: string },
    ) => Promise<void>;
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

/** Counts rows for a check run's summary (ADR 0057); a no-op where nothing reads it. */
export type Tally = (key: TallyKey, n?: number) => void;

const ignore: Tally = () => undefined;

/** Awaits a write, then counts its result. */
async function counted<A>(write: Promise<A>, count: (result: A) => void) {
  const result = await write;

  count(result);

  return result;
}

/** The writers bound to one transaction; each counts the rows it changed through `tally`. */
export function hubWriters(tx: DbTx, tally: Tally = ignore): HubWriters {
  return {
    signals: {
      refresh: async (scope, kind, sourceId) =>
        counted(
          refreshSource(tx, scope, readersAt(scope), kind, sourceId).then((rows) => rows.length),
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
