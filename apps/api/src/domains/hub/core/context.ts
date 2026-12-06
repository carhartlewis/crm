/** What the hub's core runs over (ADR 0054, spec 8), and the steps its parts share. */
import { type HubEventInput, MAX_EVENT_DEPTH } from "@comp/core/events";
import { canEmit, ListenerError, type TallyKey } from "@comp/core/events/listener";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect } from "effect";
import type { StoreError } from "../../../platform/failures.ts";
import type { Runner } from "../../../platform/runtime.ts";
import type { DbTx } from "../../../platform/txid.ts";
import type { HubEvent } from "@comp/core/events";
import type { ApplyCtx } from "@comp/core/events/listener";
import type { RegisteredListener } from "../listener.ts";
import type { HubQueueService } from "../hub-queue.ts";
import type { HubStoreService } from "../hub-store.ts";
import { outboxRow } from "../outbox.ts";
import type { HubWriters } from "../writers/index.ts";
import { CHAIN_LIMIT } from "./rules.ts";

/** Counts the rows a delivery changed, for its run's summary (ADR 0057). */
export type HubTally = (key: TallyKey, n?: number) => void;

/** The hub's store, queue and listeners, and the runner `ctx.emit` runs on. */
export interface HubEnv {
  readonly store: HubStoreService;
  readonly queue: HubQueueService;
  readonly listeners: readonly RegisteredListener[];
  readonly byId: ReadonlyMap<string, RegisteredListener>;
  /** The writers of one transaction; they count the rows they change through `tally`. */
  readonly writers: (tx: DbTx, tally: HubTally) => HubWriters;
  readonly runner: Runner;
}

/** Ids of events, runs and step rows. */
export const newId = (kind: "workflow_event" | "workflow_run" | "workflow_step_run") =>
  createId(ID_PREFIXES[kind]);

/** Adds jobs after a commit; one that cannot be queued is logged, and the rest still go. */
export const queued = (what: string, adds: readonly Effect.Effect<void, StoreError>[]) =>
  Effect.forEach(
    adds,
    (add) =>
      add.pipe(
        Effect.catch((cause) => Effect.logWarning(`hub: ${what} could not be queued`, cause)),
      ),
    { concurrency: "unbounded", discard: true },
  );

/** The deduplicated `dispatch` job; a failure waits for the minute dispatch. */
export const wakeDispatch = (env: HubEnv) =>
  env.queue
    .wake()
    .pipe(
      Effect.catch((cause) =>
        Effect.logWarning("hub: wake failed; the minute dispatch picks it up", cause),
      ),
    );

/** The engine's `run` jobs of these runs, while the engine is on. */
export const runJobs = (env: HubEnv, runIds: readonly string[]) => {
  const { run } = env.queue;

  return queued("a run's job", run ? runIds.map((runId) => run(runId)) : []);
};

/**
 * `ctx.emit` for one listener: depth + 1 from `cause` (0 without one), dropped and logged past
 * `MAX_EVENT_DEPTH`, refused as a `bug` for a type the listener does not declare.
 */
const emitIn = Effect.fnUntraced(function* (
  env: HubEnv,
  listener: RegisteredListener,
  tx: DbTx,
  workspaceId: string,
  cause: HubEvent | null,
  onEmit: () => void,
  input: HubEventInput,
) {
  if (!canEmit(listener, input.type))
    return yield* new ListenerError({
      code: "bug",
      message: `${listener.id} emitted ${input.type}, which its emits do not list`,
    });

  const depth = cause ? cause.depth + 1 : 0;

  if (depth > MAX_EVENT_DEPTH) {
    const chain = cause ? yield* env.store.causeChain(cause.id, CHAIN_LIMIT) : [];

    yield* Effect.logWarning(
      `hub: ${listener.id} dropped ${input.type} at depth ${depth} in ${workspaceId}; chain ${chain
        .map((link) => `${link.type} ${link.id}`)
        .join(" ← ")}`,
    );

    return;
  }

  yield* env.store.insertEventIn(
    tx,
    outboxRow({ ...input, workspaceId }, newId("workflow_event"), depth, cause?.id ?? null),
  );
  onEmit();
});

/**
 * What a listener's `apply` and `reconcile` get. `ctx.emit` is a Promise in the listener
 * contract, so it runs on the hub's runner; `onEmit` counts each event it recorded.
 */
export function applyCtx(
  env: HubEnv,
  listener: RegisteredListener,
  tx: DbTx,
  workspaceId: string,
  at: Date,
  cause: HubEvent | null,
  onEmit: () => void,
  tally: HubTally = () => undefined,
): ApplyCtx<DbTx, HubWriters> {
  return {
    tx,
    workspaceId,
    now: at,
    emit: (input) => env.runner.run(emitIn(env, listener, tx, workspaceId, cause, onEmit, input)),
    writers: env.writers(tx, tally),
    tally,
  };
}
