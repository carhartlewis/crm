import { createMemoryKv } from "@comp/core/kv";
import { BunHttpServer } from "@effect/platform-bun";
import { expect, test } from "bun:test";
import {
  ConfigProvider,
  Context,
  Effect,
  Layer,
  Logger,
  Option,
  Schedule,
  type Scope,
} from "effect";
import { HttpServer } from "effect/http";
import { Auth } from "../domains/auth/auth.ts";
import { HubQueue } from "../domains/hub/hub-queue.ts";
import { HubWorker } from "../domains/hub/hub-worker.ts";
import { MemoryCopies } from "../domains/memory/memory-copies.ts";
import { RatesUnavailable } from "../domains/money/errors.ts";
import { RatesSource } from "../domains/money/rates-source.ts";
import { PentestJobs } from "../domains/pentests/pentest-jobs.ts";
import { ScanJobs } from "../domains/scans/scan-jobs.ts";
import { WorkflowQueue } from "../domains/workflows/engine/workflow-queue.ts";
import { Kv } from "../platform/kv.ts";
import { AppLayer, HttpServerLayer } from "./app-layer.ts";

/**
 * Nothing listens on port 1: the pg pool and the Bun Redis clients connect lazily, so the graph
 * builds, and the background passes that do query (backfills, the reseal) fail and log.
 */
const config = ConfigProvider.fromUnknown({
  DATABASE_URL: "postgresql://none:none@127.0.0.1:1/none",
  REDIS_URL: "redis://127.0.0.1:1",
  BETTER_AUTH_SECRET: "a-test-secret-that-is-at-least-32-chars",
  BETTER_AUTH_URL: "http://127.0.0.1:3000",
  WEB_ORIGIN: "http://127.0.0.1:3000",
  GOOGLE_CLIENT_ID: "test-client",
  GOOGLE_CLIENT_SECRET: "test-secret",
  ELECTRIC_SECRET: "a-test-electric-secret",
});

/**
 * The startup passes that run in their layer's scope. With no database each one fails and logs,
 * which shows it started.
 */
const STARTUP_PASSES = [
  "companies: logo backfill failed",
  "companies: normalizing historical profiles failed",
  "workflows: deriving the draft columns failed",
  "connections: sealing credentials again failed",
];

/** Records when each fake worker starts and when its scope interrupts it. */
function workers() {
  const started: string[] = [];
  const stopped: string[] = [];

  const worker = (name: string) =>
    Effect.gen(function* () {
      started.push(name);
      yield* Effect.forkScoped(
        Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => stopped.push(name)))),
      );
    });

  return { started, stopped, worker };
}

/** Builds a fake in the memo map under the real layer it stands in for. */
type Seed = (memoMap: Layer.MemoMap, scope: Scope.Scope) => Effect.Effect<unknown>;

const fake =
  <A>(real: Layer.Layer<A, unknown, unknown>, stand: Layer.Layer<A>): Seed =>
  (memoMap, scope) =>
    memoMap.getOrElseMemoize(
      // SAFETY: the memo map uses `real` only as the key; it builds `stand`, which needs nothing.
      real as Layer.Layer<A>,
      scope,
      (memo, inner) => Layer.buildWithMemoMap(stand, memo, inner),
    );

/**
 * What talks to a database, Redis or the network while the graph builds: BullMQ queues and
 * workers, the exchange-rate source, and better-auth, which registers the agent's OAuth client
 * in Postgres before the API starts. The HTTP server listens on a free port.
 */
function fakes(worker: (name: string) => Effect.Effect<void, never, Scope.Scope>) {
  return [
    fake(Kv.layer, Layer.succeed(Kv, createMemoryKv())),
    fake(
      Auth.layer,
      Layer.mock(Auth, {
        setMailConnection: () => Effect.die(new Error("not in this test")),
        googleTokens: () => Effect.die(new Error("not in this test")),
        handler: () => Effect.die(new Error("no better-auth in this test")),
        authorizeMcp: () => Effect.die(new Error("no better-auth in this test")),
        session: () => Effect.succeed(Option.none()),
      }),
    ),
    fake(
      WorkflowQueue.layer,
      Layer.mock(WorkflowQueue, {
        // SAFETY: the BullMQ queue is read only with `AGENT_PROXY_SECRET`, which is not set.
        queue: undefined as never,
        run: () => Effect.void,
      }),
    ),
    fake(
      HubQueue.layer,
      Layer.succeed(HubQueue, {
        deliver: () => Effect.void,
        reconcile: () => Effect.void,
        wake: () => Effect.void,
        provision: () => Effect.void,
        run: null,
      }),
    ),
    fake(
      ScanJobs.layer,
      Layer.succeed(ScanJobs, { scan: () => Effect.void, work: () => worker("scans") }),
    ),
    fake(
      PentestJobs.layer,
      Layer.succeed(PentestJobs, { run: () => Effect.void, work: () => worker("pentests") }),
    ),
    fake(
      MemoryCopies.layer,
      Layer.succeed(MemoryCopies, {
        enqueue: () => Effect.void,
        work: () => worker("memory copies"),
      }),
    ),
    fake(
      HubWorker.layer,
      Layer.effect(HubWorker, Effect.as(worker("hub"), HubWorker.of({ concurrency: 1 }))),
    ),
    fake(
      RatesSource.layer,
      Layer.succeed(RatesSource, {
        fetch: () => Effect.fail(new RatesUnavailable({ cause: "offline in tests" })),
      }),
    ),
    fake(HttpServerLayer, BunHttpServer.layerTest),
  ];
}

/**
 * Builds the real app layer in one memo map. Layers are memoised by reference, so building each
 * fake under its real layer first makes the whole graph use it.
 */
const buildApp = Effect.fnUntraced(function* (
  worker: (name: string) => Effect.Effect<void, never, Scope.Scope>,
) {
  const scope = yield* Effect.scope;
  const memoMap = yield* Layer.makeMemoMap;

  yield* Effect.forEach(fakes(worker), (seed) => seed(memoMap, scope), { discard: true });

  return yield* Layer.buildWithMemoMap(Layer.mergeAll(AppLayer, HttpServerLayer), memoMap, scope);
});

test("the app layer builds without a database, serves its routes and stops every worker", async () => {
  const { started, stopped, worker } = workers();
  const logs: string[] = [];

  const status = await Effect.gen(function* () {
    const context = yield* buildApp(worker);
    const { address } = Context.get(context, HttpServer.HttpServer);
    const port = "port" in address ? address.port : 0;

    const response = yield* Effect.promise(() => fetch(`http://127.0.0.1:${port}/api/health`));

    yield* Effect.sync(() => STARTUP_PASSES.every((pass) => logs.includes(pass))).pipe(
      Effect.repeat({ until: (all) => all, schedule: Schedule.spaced("10 millis") }),
      Effect.timeout("10 seconds"),
    );

    expect(started.toSorted()).toEqual(["hub", "memory copies", "pentests", "scans"]);
    expect(stopped).toEqual([]);

    return response.status;
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        ConfigProvider.layer(config),
        Logger.layer([Logger.make(({ message }) => logs.push(String(message)))]),
      ),
    ),
    Effect.runPromise,
  );

  expect(status).toBe(204);
  expect(logs).toEqual(expect.arrayContaining(STARTUP_PASSES));
  expect(stopped.toSorted()).toEqual(["hub", "memory copies", "pentests", "scans"]);
}, 30_000);
