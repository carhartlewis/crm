/** Recording and dispatch (ADR 0054, spec 8.1, 8.2): events in, runs and deliveries out. */
import { decodeEvent, type StoredEvent } from "@comp/core/events";
import { subjectKeyOf } from "@comp/core/events/listener";
import { Effect, Result } from "effect";
import type { DbTx } from "../../../platform/txid.ts";
import { planCheckRun, planEvent } from "../../workflows/workflow-plan.ts";
import type { DeliveryRoute, HubRecordInput } from "../hub-store.ts";
import { outboxRow } from "../outbox.ts";
import { type HubEnv, newId, queued, runJobs, wakeDispatch } from "./context.ts";
import { DELIVER_DELAY_MS, EVENT_BATCH, MAX_EVENT_PAGES } from "./rules.ts";

/** An API write's event, in its own transaction, at depth 0. Wake dispatch after the commit. */
export const recordIn = (env: HubEnv, tx: DbTx, input: HubRecordInput) =>
  env.store.insertEventIn(tx, outboxRow(input, newId("workflow_event")));

/** Events outside any write of ours (`member.joined`, the mailbox tick), then a wake. */
export const recordNow = Effect.fnUntraced(function* (
  env: HubEnv,
  inputs: readonly HubRecordInput[],
) {
  if (inputs.length === 0) return 0;

  const inserted = yield* env.store.insertEvents(
    inputs.map((input) => outboxRow(input, newId("workflow_event"))),
  );

  yield* wakeDispatch(env);

  return inserted;
});

/** The listeners an event goes to: those whose events include its type, by subject key. */
function routesOf(env: HubEnv, row: StoredEvent): DeliveryRoute[] {
  const listening = env.listeners.filter((listener) =>
    listener.events.some((type) => type === row.type),
  );

  if (listening.length === 0) return [];

  const decoded = decodeEvent(row);
  // An event that does not decode still gets its deliveries; each fails with `invalid`.
  const event = Result.isSuccess(decoded) ? decoded.success : null;

  return listening.map((listener) => ({
    listener: listener.id,
    subjectKey: event ? subjectKeyOf(listener, event) : (row.subjectId ?? row.id),
  }));
}

/**
 * Claims pages of events: plans their workflow runs, writes one delivery per listener, and
 * marks them processed, each page in one transaction. After each commit it queues the runs
 * (only while the engine is on) and one `deliver` job per key.
 */
export const dispatch = Effect.fnUntraced(function* (env: HubEnv) {
  const summary = { events: 0, runs: 0, deliveries: 0, checkRuns: 0 };

  for (let page = 0; page < MAX_EVENT_PAGES; page += 1) {
    const claimed = yield* env.store.claimEvents(
      EVENT_BATCH,
      (event, listening) => planEvent(event, listening, newId),
      (row) => routesOf(env, row),
      (event, check) => planCheckRun(event, check, newId),
    );

    yield* runJobs(
      env,
      claimed.runs.map((run) => run.id),
    );
    yield* queued(
      "a deliver job",
      claimed.deliveries.map((key) => env.queue.deliver(key, DELIVER_DELAY_MS)),
    );

    summary.events += claimed.events.length;
    summary.runs += claimed.runs.length;
    summary.deliveries += claimed.deliveries.length;
    summary.checkRuns += claimed.checkRuns;

    if (claimed.events.length < EVENT_BATCH) break;
  }

  return summary;
});
