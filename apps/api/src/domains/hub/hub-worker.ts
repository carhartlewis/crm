import { Cause, Context, Duration, Effect, Layer, Redacted } from "effect";
import { AppConfig } from "../../config.ts";
import { makeRunner } from "../../platform/runtime.ts";
import { Provisioning } from "../workflows/workflow-provision.ts";
import { acquireHubQueue, startHubWorker, upsertHubSchedulers } from "./hub-bullmq.ts";
import { Hub } from "./hub.ts";

/** The system workflows of every workspace wait this long after the start (ADR 0057). */
const STARTUP_PROVISION_DELAY = Duration.seconds(3);

/** What the running worker reports: the jobs it runs at once across every API instance. */
export interface HubWorkerService {
  readonly concurrency: number;
}

/**
 * The hub's BullMQ worker and schedulers (ADR 0054, spec 8.5): each job runs a `Hub` method on
 * this layer's runner, so it keeps the app's context, and closing the layer lets running jobs
 * finish first. The `provision` job and the startup pass provision system workflows (ADR 0057).
 */
export class HubWorker extends Context.Service<HubWorker, HubWorkerService>()(
  "@comp/api/hub/HubWorker",
) {
  static readonly layer = Layer.effect(
    HubWorker,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const hub = yield* Hub;
      const provisioning = yield* Provisioning;
      const runner = yield* makeRunner();
      const redisUrl = Redacted.value(config.redisUrl);
      const { queue } = yield* acquireHubQueue(redisUrl);

      yield* startHubWorker({
        redisUrl,
        queue,
        concurrency: config.hubConcurrency,
        runner,
        handlers: {
          dispatch: hub.dispatch,
          deliver: hub.deliver,
          repair: hub.repair,
          clock: hub.clock,
          reconcile: hub.reconcile,
          daily: hub.daily,
          provision: provisioning.provisionWorkspace,
        },
      }).pipe(Effect.orDie);

      yield* upsertHubSchedulers(queue).pipe(Effect.orDie);

      // The system workflows of every workspace, once per preset version, off the start path.
      yield* provisioning.provisionAll().pipe(
        Effect.delay(STARTUP_PROVISION_DELAY),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning("hub: startup provisioning failed", cause),
        ),
        Effect.forkScoped,
      );

      return HubWorker.of({ concurrency: config.hubConcurrency });
    }),
  );
}
