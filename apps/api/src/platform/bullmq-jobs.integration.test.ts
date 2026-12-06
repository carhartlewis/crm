import { afterAll, describe, expect, test } from "bun:test";
import { RedisClient } from "bun";
import { Effect } from "effect";
import { createHubQueue } from "../domains/hub/hub-bullmq.ts";
import { createPentestsQueue, pentestJobId } from "../domains/pentests/pentests-bullmq.ts";
import { createScansQueue, scanJobId } from "../domains/scans/scans-bullmq.ts";

/**
 * The jobs that carry their own ids reach the local Redis of `turbo dev`: BullMQ refuses a custom
 * job id with a colon, so a `reconcile`, `scan` or `run` job with one is never queued. It skips
 * without Redis.
 */

const REDIS_URL = process.env["WORKFLOW_TEST_REDIS_URL"] ?? "redis://localhost:56379/1";

async function reachable() {
  try {
    const redis = new RedisClient(REDIS_URL, { connectionTimeout: 1000, autoReconnect: false });

    await redis.send("PING", []);
    redis.close();

    return true;
  } catch {
    return false;
  }
}

const infra = await reachable();

describe.skipIf(!infra)("BullMQ jobs with their own ids", () => {
  const prefix = `comp-test-jobs-${crypto.randomUUID().slice(0, 8)}`;
  const hub = createHubQueue(REDIS_URL, prefix);
  const scans = createScansQueue(REDIS_URL, prefix);
  const pentests = createPentestsQueue(REDIS_URL, prefix);
  const queues = [hub.queue, scans.queue, pentests.queue];

  afterAll(async () => {
    for (const queue of queues) {
      // oxlint-disable-next-line no-await-in-loop -- three queues, one after another.
      await queue.obliterate({ force: true });
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await queue.close();
    }
  });

  test("a listener's reconcile is queued once per tag", async () => {
    const state = { listener: "tasks", workspaceId: "ws_jobs", version: 4 };

    await Effect.runPromise(hub.jobs.reconcile(state, false, "v4"));
    await Effect.runPromise(hub.jobs.reconcile(state, false, "v4"));

    const waiting = await hub.queue.getJobs(["waiting", "delayed"]);

    expect(waiting.map((job) => job.name)).toEqual(["reconcile"]);
  });

  test("a scan and a pentest run are queued under their own ids", async () => {
    await Effect.runPromise(scans.jobs.scan("vsc_jobs"));
    await Effect.runPromise(pentests.jobs.run("ptr_jobs"));

    expect((await scans.queue.getJob(scanJobId("vsc_jobs")))?.data).toEqual({
      kind: "scan",
      scanId: "vsc_jobs",
    });
    expect((await pentests.queue.getJob(pentestJobId("ptr_jobs")))?.data).toEqual({
      kind: "run",
      runId: "ptr_jobs",
    });
  });
});
