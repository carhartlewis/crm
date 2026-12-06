import { describe, expect, test } from "bun:test";
import { type EventType, type HubEvent, MAX_EVENT_DEPTH } from "@comp/core/events";
import { type HubListener, ListenerError } from "@comp/core/events/listener";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { SCAN_CHECK_ID } from "@comp/workflows/checks";
import { Effect } from "effect";
import { StoreError } from "../../platform/failures.ts";
import {
  AGENT_OFF_DELAY_MS,
  backoffMs,
  DELIVER_DELAY_MS,
  LEASE_MS,
  MAX_ATTEMPTS,
} from "./core/rules.ts";
import { handleHubJob, type HubJobHandlers } from "./hub-bullmq.ts";
import { createMemoryHubStore, type MemoryTx } from "./hub-store-memory.ts";
import type { DeliveryKey, HubRecordInput } from "./hub-store.ts";
import { makeTestHub } from "./testing.ts";

const WS = "ws_hub";
const T0 = Date.parse("2026-12-03T10:00:00Z");

type TestListener = HubListener<MemoryTx, Record<never, never>, unknown>;

const newControl = () => createId(ID_PREFIXES.control);

const stateChanged = (event: HubEvent): HubRecordInput => ({
  workspaceId: event.workspaceId,
  type: "control.state_changed",
  subjectId: event.subjectId,
  payload: { from: "incomplete", to: "passing" },
});

/** A listener that keeps what it applied, in commit order, and fails when `fail` says so. */
function recorder(
  id: string,
  options: {
    readonly events?: readonly EventType[];
    readonly emits?: readonly EventType[];
    readonly fail?: (event: HubEvent) => ListenerError | null;
    readonly emit?: (event: HubEvent) => HubRecordInput | null;
    readonly version?: number;
    readonly reconcile?: boolean;
    readonly batch?: number;
  } = {},
) {
  const applied: string[] = [];
  const reconciled: string[] = [];

  const listener: TestListener = {
    id,
    version: options.version ?? 1,
    events: options.events ?? ["control.updated"],
    emits: options.emits ?? [],
    batch: options.batch,
    apply: (events, _prepared, ctx) =>
      Effect.gen(function* () {
        for (const event of events) {
          const failure = options.fail?.(event) ?? null;

          if (failure) return yield* failure;

          const next = options.emit?.(event) ?? null;

          if (next) yield* Effect.promise(() => ctx.emit(next));

          ctx.tx.onCommit(() => void applied.push(event.subjectId));
        }
      }),
    reconcile: options.reconcile
      ? (workspaceId, ctx) =>
          Effect.sync(() => ctx.tx.onCommit(() => void reconciled.push(workspaceId)))
      : undefined,
  };

  return { listener, applied, reconciled };
}

function setup(listeners: readonly TestListener[], options: { readonly engineOn?: boolean } = {}) {
  let clock = T0;
  const now = () => clock;
  const memory = createMemoryHubStore({ workspaces: [WS], start: T0 });
  const delivers: { key: DeliveryKey; delayMs: number }[] = [];
  const reconciles: { listener: string; workspaceId: string; daily: boolean; tag: string }[] = [];
  const runs: string[] = [];
  const logs: string[] = [];
  let wakes = 0;

  const hub = makeTestHub({
    store: memory.store,
    listeners,
    writers: () => ({}),
    jobs: {
      deliver: (key, delayMs) =>
        Effect.sync(() => {
          delivers.push({ key, delayMs });
        }),
      reconcile: (state, daily, tag) =>
        Effect.sync(() => {
          reconciles.push({ listener: state.listener, workspaceId: state.workspaceId, daily, tag });
        }),
      wake: () =>
        Effect.sync(() => {
          wakes += 1;
        }),
    },
    runs:
      options.engineOn === false
        ? null
        : {
            run: (runId) =>
              Effect.sync(() => {
                runs.push(runId);
              }),
          },
    now,
    log: (message) => logs.push(message),
  });

  const updated = (controlId: string): HubRecordInput => ({
    workspaceId: WS,
    type: "control.updated",
    subjectId: controlId,
    payload: { change: "status" },
  });

  return {
    hub,
    memory,
    delivers,
    reconciles,
    runs,
    logs,
    control: newControl,
    updated,
    wakes: () => wakes,
    tick: (ms: number) => {
      clock += ms;
    },
    record: (inputs: readonly HubRecordInput[]) => hub.recordNow(inputs),
  };
}

describe("dispatch (spec 8.1)", () => {
  test("one delivery per listener whose events include the type, none for other types", async () => {
    const a = recorder("state-a");
    const b = recorder("state-b");
    const other = recorder("other", { events: ["person.added"] });
    const env = setup([a.listener, b.listener, other.listener]);
    const id = env.control();

    await env.record([
      env.updated(id),
      {
        workspaceId: WS,
        type: "policy.created",
        subjectId: createId(ID_PREFIXES.policy),
        payload: {},
      },
    ]);

    expect(await env.hub.dispatch()).toEqual({ events: 2, runs: 0, deliveries: 2, checkRuns: 0 });
    expect(env.memory.deliveries().map((row) => [row.listener, row.subjectKey])).toEqual([
      ["state-a", id],
      ["state-b", id],
    ]);
    expect(env.memory.events().every((event) => event.processedAt !== null)).toBe(true);
    expect(env.delivers.map((entry) => [entry.key.listener, entry.delayMs])).toEqual([
      ["state-a", DELIVER_DELAY_MS],
      ["state-b", DELIVER_DELAY_MS],
    ]);
  });

  test("two dispatchers make no duplicates", async () => {
    const a = recorder("state-a");
    const env = setup([a.listener]);

    await env.record([env.updated(env.control()), env.updated(env.control())]);
    await Promise.all([env.hub.dispatch(), env.hub.dispatch(), env.hub.dispatch()]);

    expect(env.memory.deliveries()).toHaveLength(2);
  });

  test("a repeated dedupe key records one event", async () => {
    const env = setup([]);
    const event = { ...env.updated(env.control()), dedupeKey: "state:x" };

    expect(await env.record([event])).toBe(1);
    expect(await env.record([event])).toBe(0);
    expect(env.memory.events()).toHaveLength(1);
  });

  test("an event with no listener and no trigger writes no delivery", async () => {
    const env = setup([recorder("state-a").listener]);

    await env.record([
      {
        workspaceId: WS,
        type: "policy.created",
        subjectId: createId(ID_PREFIXES.policy),
        payload: {},
      },
    ]);
    await env.hub.dispatch();

    expect(env.memory.deliveries()).toEqual([]);
  });
});

describe("waking dispatch", () => {
  test("a wake that cannot be queued is logged, and the events stay recorded", async () => {
    const memory = createMemoryHubStore({ workspaces: [WS], start: T0 });
    const logs: string[] = [];

    const hub = makeTestHub({
      store: memory.store,
      listeners: [],
      writers: () => ({}),
      jobs: {
        deliver: () => Effect.void,
        reconcile: () => Effect.void,
        wake: () =>
          Effect.fail(new StoreError({ operation: "hub.queue.wake", cause: "Redis is down" })),
      },
      runs: null,
      now: () => T0,
      log: (message) => logs.push(message),
    });

    expect(
      await hub.recordNow([
        {
          workspaceId: WS,
          type: "control.updated",
          subjectId: newControl(),
          payload: { change: "status" },
        },
      ]),
    ).toBe(1);
    await hub.wake();

    expect(memory.events()).toHaveLength(1);
    expect(logs.filter((line) => line.includes("wake failed"))).toHaveLength(2);
  });

  test("a resume of the scan check queues nothing", async () => {
    const env = setup([recorder("state-a").listener]);

    expect(await env.hub.resumed(WS, SCAN_CHECK_ID)).toBe(0);
    expect(env.delivers).toEqual([]);
    expect(env.reconciles).toEqual([]);
  });
});

describe("delivery (spec 8.1, 8.7)", () => {
  test("a batch applies in order and marks every row done in one transaction", async () => {
    const a = recorder("state-a", { events: ["control.updated"] });
    const env = setup([a.listener]);
    const id = env.control();

    await env.record([env.updated(id), env.updated(id), env.updated(id)]);
    await env.hub.dispatch();

    const [key] = env.delivers.map((entry) => entry.key);

    if (!key) throw new Error("key");

    expect(await env.hub.deliver(key)).toBe("done");
    expect(a.applied).toEqual([id, id, id]);
    expect(env.memory.deliveries().map((row) => [row.status, row.attempts])).toEqual([
      ["done", 1],
      ["done", 1],
      ["done", 1],
    ]);
  });

  test("per-subject order holds with a failing middle event", async () => {
    let failing = "";

    const a = recorder("state-a", {
      fail: (event) =>
        event.id === failing ? new ListenerError({ code: "upstream", message: "down" }) : null,
    });

    const env = setup([a.listener]);
    const id = env.control();

    await env.record([env.updated(id), env.updated(id), env.updated(id)]);
    await env.hub.dispatch();

    const events = env.memory.events();

    failing = events[1]?.id ?? "";

    const key: DeliveryKey = { listener: "state-a", workspaceId: WS, subjectKey: id };

    expect(await env.hub.deliver(key)).toBe("failed");

    const [first, middle, last] = env.memory.deliveries();

    // The first is done; the middle backs off; the last waits behind it with no attempt counted.
    expect(first?.status).toBe("done");
    expect(middle).toMatchObject({ status: "pending", attempts: 1, errorCode: "upstream" });
    expect(middle?.nextAttemptAt.getTime()).toBe(T0 + backoffMs(1));
    expect(last).toMatchObject({ status: "pending", attempts: 0 });
    expect(a.applied).toEqual([id]);

    // Before the backoff ends nothing runs, the last row included.
    expect(await env.hub.deliver(key)).toBe("idle");
    expect(a.applied).toEqual([id]);

    // After it, the middle runs first, then the last.
    failing = "";
    env.tick(backoffMs(1));
    expect(await env.hub.deliver(key)).toBe("done");
    expect(a.applied).toEqual([id, id, id]);
  });

  test("other subjects are not held up by a subject in backoff", async () => {
    const stuck = { id: "" };

    const a = recorder("state-a", {
      fail: (event) =>
        event.subjectId === stuck.id
          ? new ListenerError({ code: "upstream", message: "down" })
          : null,
    });

    const env = setup([a.listener]);
    const [one, two] = [env.control(), env.control()];

    if (!one || !two) throw new Error("ids");

    stuck.id = one;
    await env.record([env.updated(one), env.updated(two)]);
    await env.hub.dispatch();

    expect(await env.hub.deliver({ listener: "state-a", workspaceId: WS, subjectKey: one })).toBe(
      "failed",
    );
    expect(await env.hub.deliver({ listener: "state-a", workspaceId: WS, subjectKey: two })).toBe(
      "done",
    );
    expect(a.applied).toEqual([two]);
  });

  test("backs off from 30 s to at most 1 h, fails after 8 attempts, and a redrive retries", async () => {
    let down = true;

    const a = recorder("state-a", {
      fail: () => (down ? new ListenerError({ code: "upstream", message: "x".repeat(400) }) : null),
    });

    const env = setup([a.listener]);
    const id = env.control();
    const key: DeliveryKey = { listener: "state-a", workspaceId: WS, subjectKey: id };

    expect([1, 2, 3, 8, 9].map(backoffMs)).toEqual([30_000, 60_000, 120_000, 3_600_000, 3_600_000]);

    await env.record([env.updated(id)]);
    await env.hub.dispatch();

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one attempt after another.
      expect(await env.hub.deliver(key)).toBe("failed");

      const [row] = env.memory.deliveries();

      expect(row?.attempts).toBe(attempt);
      expect(row?.error).toHaveLength(300);

      if (attempt < MAX_ATTEMPTS) {
        expect(row?.status).toBe("pending");
        // A delayed deliver job at the next attempt.
        expect(env.delivers.at(-1)).toEqual({ key, delayMs: backoffMs(attempt) });
        env.tick(backoffMs(attempt));
      }
    }

    expect(env.memory.deliveries()[0]?.status).toBe("failed");
    expect(
      env.logs.some((line) => line.includes("state-a in ws_hub") && line.includes("upstream")),
    ).toBe(true);

    down = false;
    expect(await env.hub.run(env.memory.store.redrive({ listener: "state-a" }, new Date(T0)))).toBe(
      1,
    );
    expect(env.memory.deliveries()[0]).toMatchObject({ status: "pending", attempts: 0 });
    expect(await env.hub.deliver(key)).toBe("done");
    expect(a.applied).toEqual([id]);
  });

  test("agent_off waits 10 minutes without counting an attempt, without limit", async () => {
    let off = true;

    const a = recorder("drafts", {
      fail: () =>
        off ? new ListenerError({ code: "agent_off", message: "The agent is off." }) : null,
    });

    const env = setup([a.listener]);
    const id = env.control();
    const key: DeliveryKey = { listener: "drafts", workspaceId: WS, subjectKey: id };

    await env.record([env.updated(id), env.updated(id)]);
    await env.hub.dispatch();

    for (let round = 0; round < MAX_ATTEMPTS + 2; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one round after another.
      expect(await env.hub.deliver(key)).toBe("failed");
      env.tick(AGENT_OFF_DELAY_MS);
    }

    expect(env.memory.deliveries().map((row) => [row.status, row.attempts, row.errorCode])).toEqual(
      [
        ["pending", 0, "agent_off"],
        ["pending", 0, "agent_off"],
      ],
    );

    off = false;
    expect(await env.hub.deliver(key)).toBe("done");
    expect(a.applied).toEqual([id, id]);
  });

  test("a lease that ends returns its rows, and the late job writes nothing", async () => {
    const a = recorder("state-a");
    const env = setup([a.listener]);
    const id = env.control();
    const key: DeliveryKey = { listener: "state-a", workspaceId: WS, subjectKey: id };

    await env.record([env.updated(id)]);
    await env.hub.dispatch();

    // A worker claims the row, then dies: the key is busy while the lease lasts.
    const claim = await env.hub.run(
      env.memory.store.claimDeliveries(key, 50, new Date(T0), new Date(T0 + LEASE_MS)),
    );

    expect(claim.kind).toBe("claimed");
    expect(await env.hub.deliver(key)).toBe("busy");

    env.tick(LEASE_MS);
    expect((await env.hub.repair()).leases).toBe(1);
    expect(env.memory.deliveries()[0]).toMatchObject({ status: "pending", attempts: 1 });

    // The dead worker's lease is gone, so its commit is refused.
    if (claim.kind !== "claimed") throw new Error("claim");

    expect(
      await env.hub.run(
        env.memory.store.completeDeliveries(
          claim.rows.map((row) => row.id),
          claim.lease,
          () => Effect.succeed(null),
        ),
      ),
    ).toEqual({ kind: "lost" });

    expect(await env.hub.deliver(key)).toBe("done");
    expect(a.applied).toEqual([id]);
    expect(env.memory.deliveries()[0]).toMatchObject({ status: "done", attempts: 2 });
  });

  test("an event that does not decode fails its delivery with invalid", async () => {
    const a = recorder("state-a");
    const env = setup([a.listener]);
    const id = env.control();

    env.memory.outbox.insert([
      {
        id: createId(ID_PREFIXES.workflow_event),
        workspaceId: WS,
        type: "control.updated",
        subjectId: id,
        actorUserId: null,
        payload: { change: "colour" },
        dedupeKey: null,
        depth: 0,
        causeEventId: null,
      },
    ]);
    await env.hub.dispatch();

    expect(await env.hub.deliver({ listener: "state-a", workspaceId: WS, subjectKey: id })).toBe(
      "done",
    );
    expect(env.memory.deliveries()[0]).toMatchObject({ status: "failed", errorCode: "invalid" });
    expect(a.applied).toEqual([]);
  });
});

describe("emits and the loop guard (spec 8.2)", () => {
  test("an emit is recorded with depth + 1 and its cause, and wakes dispatch", async () => {
    const a = recorder("state-a", { emits: ["control.state_changed"], emit: stateChanged });
    const env = setup([a.listener]);
    const id = env.control();

    await env.record([env.updated(id)]);
    await env.hub.dispatch();

    const wakes = env.wakes();

    await env.hub.deliver({ listener: "state-a", workspaceId: WS, subjectKey: id });

    const [cause, emitted] = env.memory.events();

    expect(emitted).toMatchObject({
      type: "control.state_changed",
      depth: 1,
      causeEventId: cause?.id,
    });
    expect(env.wakes()).toBe(wakes + 1);
  });

  test("an emit at depth 11 is dropped and logged, and the delivery is still done", async () => {
    const a = recorder("state-a", {
      events: ["control.state_changed"],
      emits: ["control.state_changed"],
      emit: stateChanged,
    });

    const env = setup([a.listener]);
    const id = env.control();

    env.memory.outbox.insert([
      {
        id: createId(ID_PREFIXES.workflow_event),
        workspaceId: WS,
        type: "control.state_changed",
        subjectId: id,
        actorUserId: null,
        payload: { from: "incomplete", to: "passing" },
        dedupeKey: null,
        depth: MAX_EVENT_DEPTH,
        causeEventId: null,
      },
    ]);
    await env.hub.dispatch();

    expect(await env.hub.deliver({ listener: "state-a", workspaceId: WS, subjectKey: id })).toBe(
      "done",
    );
    expect(env.memory.events()).toHaveLength(1);
    expect(env.memory.deliveries()[0]?.status).toBe("done");
    expect(a.applied).toEqual([id]);
    expect(
      env.logs.some((line) => line.includes("dropped control.state_changed at depth 11")),
    ).toBe(true);
  });

  test("an emit of a type the listener does not declare fails the delivery as a bug", async () => {
    const a = recorder("state-a", { emit: stateChanged });
    const env = setup([a.listener]);
    const id = env.control();

    await env.record([env.updated(id)]);
    await env.hub.dispatch();
    await env.hub.deliver({ listener: "state-a", workspaceId: WS, subjectKey: id });

    expect(env.memory.deliveries()[0]).toMatchObject({ status: "pending", errorCode: "bug" });
    expect(env.memory.events()).toHaveLength(1);
  });
});

describe("repair and reconcile (spec 8.5, 8.8)", () => {
  test("repair queues due keys and fails rows of a listener the registry dropped", async () => {
    const a = recorder("state-a");
    const gone = recorder("gone");
    const before = setup([a.listener, gone.listener]);
    const id = before.control();

    await before.record([before.updated(id)]);
    await before.hub.dispatch();

    // The same store under a registry without `gone`.
    const after = makeTestHub({
      store: before.memory.store,
      listeners: [a.listener],
      writers: () => ({}),
      jobs: {
        deliver: (key, delayMs) =>
          Effect.sync(() => {
            before.delivers.push({ key, delayMs });
          }),
        reconcile: () => Effect.void,
        wake: () => Effect.void,
      },
      runs: null,
      now: () => T0,
    });

    before.delivers.length = 0;

    const summary = await after.repair();

    expect(summary).toMatchObject({ unknown: 1, due: 1 });
    expect(before.delivers).toEqual([
      { key: { listener: "state-a", workspaceId: WS, subjectKey: id }, delayMs: 0 },
    ]);
    expect(before.memory.deliveries().find((row) => row.listener === "gone")).toMatchObject({
      status: "failed",
      errorCode: "unknown_listener",
    });
  });

  test("a new listener and a raised version reconcile every workspace once per version", async () => {
    const v1 = recorder("evidence", { reconcile: true, version: 1 });
    const env = setup([v1.listener]);

    env.memory.addWorkspace("ws_other");

    await env.hub.repair();
    expect(env.reconciles.map((job) => [job.workspaceId, job.tag])).toEqual([
      [WS, "v1"],
      ["ws_other", "v1"],
    ]);

    for (const job of env.reconciles) {
      // oxlint-disable-next-line no-await-in-loop -- one job after another.
      await env.hub.reconcile(job.listener, job.workspaceId, job.daily);
    }

    expect(v1.reconciled).toEqual([WS, "ws_other"]);
    expect(env.memory.state(WS, "evidence")?.version).toBe(1);

    env.reconciles.length = 0;
    await env.hub.repair();
    expect(env.reconciles).toEqual([]);

    // Version 2 of the same listener: every workspace again.
    const v2 = recorder("evidence", { reconcile: true, version: 2 });

    const raised = makeTestHub({
      store: env.memory.store,
      listeners: [v2.listener],
      writers: () => ({}),
      jobs: {
        deliver: () => Effect.void,
        reconcile: (state, daily, tag) =>
          Effect.sync(() => {
            env.reconciles.push({
              listener: state.listener,
              workspaceId: state.workspaceId,
              daily,
              tag,
            });
          }),
        wake: () => Effect.void,
      },
      runs: null,
      now: () => T0,
    });

    await raised.repair();
    expect(env.reconciles.map((job) => job.tag)).toEqual(["v2", "v2"]);
  });

  test("the daily pass reconciles daily listeners in every workspace, tagged by day", async () => {
    const daily = recorder("signals", { reconcile: true });
    const env = setup([{ ...daily.listener, daily: true }, recorder("tasks").listener]);

    expect(await env.hub.daily()).toBe(1);
    expect(env.reconciles).toEqual([
      { listener: "signals", workspaceId: WS, daily: true, tag: "day:2026-12-03" },
    ]);

    await env.hub.reconcile("signals", WS, true);
    expect(env.memory.state(WS, "signals")?.dailyAt?.getTime()).toBe(T0);
  });

  test("prune drops done rows after 7 days, failed rows after 30, and events with no open delivery", async () => {
    const a = recorder("state-a");
    const env = setup([a.listener]);
    const id = env.control();

    await env.record([env.updated(id)]);
    await env.hub.dispatch();
    await env.hub.deliver({ listener: "state-a", workspaceId: WS, subjectKey: id });

    env.tick(6 * 86_400_000);
    expect((await env.hub.repair()).pruned).toEqual({ deliveries: 0, events: 0, runs: 0 });

    env.tick(2 * 86_400_000);
    expect((await env.hub.repair()).pruned).toEqual({ deliveries: 1, events: 1, runs: 0 });
  });
});

describe("the job data", () => {
  test("decodes each job and drops data it cannot read", async () => {
    const seen: string[] = [];

    const see = (line: string) => Effect.sync(() => seen.push(line));

    const handlers: HubJobHandlers = {
      provision: (workspaceId) => see(`provision ${workspaceId}`),
      dispatch: () => see("dispatch"),
      deliver: (key) => see(`deliver ${key.listener} ${key.subjectKey}`),
      repair: () => see("repair"),
      clock: () => see("clock"),
      reconcile: (listener, workspaceId, daily) =>
        see(`reconcile ${listener} ${workspaceId} ${daily}`),
      daily: () => see("daily"),
    };

    const handle = (job: Parameters<typeof handleHubJob>[0]) =>
      Effect.runPromise(handleHubJob(job, handlers));

    expect(await handle({ data: { kind: "dispatch" } })).toBe("done");
    expect(
      await handle({
        data: { kind: "deliver", listener: "tasks", workspaceId: WS, subjectKey: "s" },
      }),
    ).toBe("done");
    expect(
      await handle({
        data: { kind: "reconcile", listener: "tasks", workspaceId: WS, daily: false },
      }),
    ).toBe("done");
    expect(await handle({ data: { kind: "provision", workspaceId: WS } })).toBe("done");
    expect(await handle({ data: { kind: "deliver", listener: 1 } })).toBe("dropped");
    expect(seen).toEqual([
      "dispatch",
      "deliver tasks s",
      `reconcile tasks ${WS} false`,
      `provision ${WS}`,
    ]);
  });
});
