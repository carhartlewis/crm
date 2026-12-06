import { Effect } from "effect";
import { makeRunner } from "../../platform/runtime.ts";
import type { DbTx } from "../../platform/txid.ts";
import { Hub } from "./hub.ts";
import type { HubRecordInput } from "./hub-store.ts";

/**
 * The hub's part in a Promise write (ADR 0062): record events in the write's Prisma transaction,
 * and wake dispatch after the commit. Postgres adapters that write inside Prisma callbacks take
 * it; `wake` never fails.
 */
export interface HubRecorder {
  readonly record: (tx: DbTx, event: HubRecordInput) => Promise<void>;
  readonly wake: () => void;
}

/** `Hub.record` and `Hub.wake` on the calling layer's runner. Needs `Hub` and a `Scope`. */
export const makeHubRecorder = Effect.fnUntraced(function* () {
  const hub = yield* Hub;
  const runner = yield* makeRunner();

  return {
    record: (tx, event) => runner.run(hub.record(tx, event)),
    wake: () => runner.fork("hub: wake", hub.wake()),
  } satisfies HubRecorder;
});
