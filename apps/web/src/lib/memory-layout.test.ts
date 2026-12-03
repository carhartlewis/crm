import { describe, expect, test } from "bun:test";
import { answerLayoutRequest, createLayoutRun } from "@comp/ui/patterns/memory-graph-layout";
import type {
  GraphPositions,
  LayoutDocument,
  LayoutResponse,
} from "@comp/ui/patterns/memory-graph-layout-protocol";
import {
  computeLayout,
  createLayoutCache,
  createLayoutWorkerClient,
  graphNodeIds,
  graphSignature,
  layOutInSlices,
  layoutFit,
  type LayoutStorage,
  type LayoutWorker,
} from "./memory-layout.ts";

const documents: LayoutDocument[] = [
  { id: "web", memories: [{ id: "f1" }, { id: "f2", memoryRelations: { f1: "updates" } }] },
  { id: "note", memories: [{ id: "f3" }] },
];

const at = (x: number, y: number) => ({ x, y });

const positions = (entries: Record<string, { x: number; y: number }>): GraphPositions =>
  new Map(Object.entries(entries));

function memoryStorage(): LayoutStorage & { readonly items: Map<string, string> } {
  const items = new Map<string, string>();

  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
}

/** A promise settled from outside, to order events in a test. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;

  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });

  return { promise, resolve, reject };
}

describe("graph signature", () => {
  test("lists sources then their facts", () => {
    expect(graphNodeIds(documents)).toEqual(["web", "f1", "f2", "note", "f3"]);
  });

  test("ignores order and tells different node sets apart", () => {
    expect(graphSignature(["a", "b", "c"])).toBe(graphSignature(["c", "a", "b"]));
    expect(graphSignature(["a", "b"])).not.toBe(graphSignature(["a", "b", "c"]));
    expect(graphSignature(["ab", "c"])).not.toBe(graphSignature(["a", "bc"]));
  });
});

describe("layoutFit", () => {
  const ids = graphNodeIds(documents);
  const signature = graphSignature(ids);
  const entry = { signature, positions: positions({ web: at(0, 0), f1: at(1, 1) }) };

  test("an entry for the same nodes places all of them", () => {
    expect(layoutFit(entry, ids, signature)).toBe("exact");
  });

  test("seeds the known nodes when new sources arrived since", () => {
    const grown = [...ids, "brief", "f4"];

    expect(layoutFit(entry, grown, graphSignature(grown))).toBe("partial");
  });

  test("an entry with none of the nodes, or no entry, means a fresh layout", () => {
    expect(layoutFit(entry, ["other"], graphSignature(["other"]))).toBe("none");
    expect(layoutFit(undefined, ids, signature)).toBe("none");
  });
});

const entry = (signature: string) => ({ signature, positions: positions({ a: at(1, 2) }) });

describe("createLayoutCache", () => {
  test("evicts the least recently used record past its capacity", () => {
    const cache = createLayoutCache({ capacity: 2 });

    cache.set("one", entry("1"));
    cache.set("two", entry("2"));
    cache.get("one");
    cache.set("three", entry("3"));

    expect(cache.get("two")).toBeUndefined();
    expect(cache.get("one")?.signature).toBe("1");
    expect(cache.get("three")?.signature).toBe("3");
  });

  test("keys by record: one user's or workspace's layout is not another's", () => {
    const cache = createLayoutCache();

    cache.set("memory:user-a:ws-1:company:c1", entry("a"));

    expect(cache.get("memory:user-b:ws-1:company:c1")).toBeUndefined();
    expect(cache.get("memory:user-a:ws-2:company:c1")).toBeUndefined();
  });

  test("outlives a reload through storage, written when scheduled", () => {
    const storage = memoryStorage();
    const scheduled: (() => void)[] = [];
    const cache = createLayoutCache({ storage, schedule: (work) => void scheduled.push(work) });

    cache.set("rec", { signature: "s", positions: positions({ a: at(1.234, -5.678) }) });

    expect(storage.items.size).toBe(0);

    for (const work of scheduled) work();

    const reloaded = createLayoutCache({ storage });

    expect(reloaded.get("rec")).toEqual({
      signature: "s",
      positions: positions({ a: at(1.2, -5.7) }),
    });
  });

  test("keeps only the most recently saved records in storage", () => {
    const storage = memoryStorage();
    const cache = createLayoutCache({ storage, storedCapacity: 2 });

    cache.set("one", entry("1"));
    cache.set("two", entry("2"));
    cache.set("three", entry("3"));

    const reloaded = createLayoutCache({ storage });

    expect(reloaded.get("one")).toBeUndefined();
    expect(reloaded.get("three")?.signature).toBe("3");
    expect([...storage.items.keys()].filter((key) => key.endsWith(":one"))).toEqual([]);
  });

  test("works from memory when storage throws or holds junk", () => {
    const throwing: LayoutStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("full");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };

    const cache = createLayoutCache({ storage: throwing });

    cache.set("rec", entry("s"));

    expect(cache.get("rec")?.signature).toBe("s");
    expect(createLayoutCache({ storage: throwing }).get("rec")).toBeUndefined();

    const junk = memoryStorage();

    junk.setItem("comp:memory-layout:v1:rec", '{"s":"x","ids":["a"],"xy":[1]}');

    expect(createLayoutCache({ storage: junk }).get("rec")).toBeUndefined();
  });
});

interface WorkerHandlers {
  onAnswer?: (response: LayoutResponse) => void;
  onError?: () => void;
}

/** A worker that answers with the real worker's handler, when the test lets it. */
function fakeWorker(hold = false) {
  const queued: (() => void)[] = [];

  const handlers: WorkerHandlers = {};

  const worker: LayoutWorker = {
    post: (request) => {
      const reply = () => handlers.onAnswer?.(answerLayoutRequest(request));

      if (hold) queued.push(reply);
      else queueMicrotask(reply);
    },
    listen: (onAnswer, onError) => {
      handlers.onAnswer = onAnswer;
      handlers.onError = onError;
    },
    terminate: () => {},
  };

  return { worker, crash: () => handlers.onError?.() };
}

describe("createLayoutWorkerClient", () => {
  test("answers each job with the worker's positions", async () => {
    let started = 0;
    const { worker } = fakeWorker();

    const client = createLayoutWorkerClient(() => {
      started += 1;

      return worker;
    });

    const [first, second] = await Promise.all([client.layout(documents), client.layout(documents)]);

    expect(started).toBe(1);
    expect(first.size).toBe(5);
    expect(second).toEqual(first);
  });

  test("a failed worker rejects its waiting jobs and every later one", async () => {
    const fake = fakeWorker(true);
    const client = createLayoutWorkerClient(() => fake.worker);
    const waiting = client.layout(documents);

    fake.crash();

    await expect(waiting).rejects.toThrow("failed");
    await expect(client.layout(documents)).rejects.toThrow();
  });

  test("a worker that can't start rejects", async () => {
    const client = createLayoutWorkerClient(() => {
      throw new Error("Workers are blocked.");
    });

    await expect(client.layout(documents)).rejects.toThrow("No layout worker.");
  });

  test("an error answer rejects that job", async () => {
    // A malformed request on purpose: a source without its facts list.
    const broken = JSON.parse('[{ "id": "doc" }]');
    const client = createLayoutWorkerClient(() => fakeWorker().worker);

    await expect(client.layout(broken)).rejects.toThrow();
  });
});

describe("layOutInSlices", () => {
  test("gives the main thread back between slices and ends where one go does", async () => {
    let clock = 0;
    let yields = 0;

    const sliced = await layOutInSlices(documents, {
      createRun: createLayoutRun,
      // Each reading moves the clock on, so every slice runs out after a tick or two.
      now: () => (clock += 5),
      yieldToMain: async () => {
        yields += 1;
      },
      budgetMs: 8,
    });

    const whole = createLayoutRun(documents);

    whole.step(() => false);

    expect(yields).toBeGreaterThan(10);
    expect(sliced).toEqual(whole.positions());
  });
});

/** A timer the test fires by hand. */
function manualWait() {
  const timers: { ms: number; signal: AbortSignal; fire: () => void }[] = [];

  return {
    timers,
    wait: (ms: number, signal: AbortSignal) =>
      new Promise<void>((fire) => void timers.push({ ms, signal, fire })),
  };
}

describe("computeLayout", () => {
  const fromWorker = positions({ web: at(1, 1) });
  const fromMain = positions({ web: at(2, 2) });

  test("takes the worker's layout and leaves the main thread alone", async () => {
    const { wait, timers } = manualWait();
    let mainRuns = 0;

    const result = await computeLayout(documents, {
      inWorker: async () => fromWorker,
      onMainThread: async () => {
        mainRuns += 1;

        return fromMain;
      },
      timeoutMs: 1_500,
      wait,
    });

    expect(result).toBe(fromWorker);
    expect(mainRuns).toBe(0);
    expect(timers[0]?.ms).toBe(1_500);
    expect(timers[0]?.signal.aborted).toBe(true);
  });

  test("falls back to the main thread when the worker fails", async () => {
    const { wait } = manualWait();

    const result = await computeLayout(documents, {
      inWorker: () => Promise.reject(new Error("No layout worker.")),
      onMainThread: async () => fromMain,
      timeoutMs: 1_500,
      wait,
    });

    expect(result).toBe(fromMain);
  });

  test("starts the main thread when the worker is slow; the first answer wins", async () => {
    const { wait, timers } = manualWait();
    const worker = deferred<GraphPositions>();
    const main = deferred<GraphPositions>();
    let mainRuns = 0;

    const result = computeLayout(documents, {
      inWorker: () => worker.promise,
      onMainThread: () => {
        mainRuns += 1;

        return main.promise;
      },
      timeoutMs: 1_500,
      wait,
    });

    await Promise.resolve();

    expect(mainRuns).toBe(0);

    timers[0]?.fire();
    await Promise.resolve();

    expect(mainRuns).toBe(1);

    main.resolve(fromMain);
    await Bun.sleep(0);
    worker.resolve(fromWorker);

    expect(await result).toBe(fromMain);
  });

  test("stops the main-thread slices once the worker answers first", async () => {
    const { wait, timers } = manualWait();
    const worker = deferred<GraphPositions>();
    let slices = 0;
    const mainSettled = Promise.withResolvers<void>();

    const result = computeLayout(documents, {
      inWorker: () => worker.promise,
      onMainThread: (graph, signal) =>
        layOutInSlices(graph, {
          createRun: createLayoutRun,
          now: () => 0,
          yieldToMain: async () => {
            slices += 1;

            // The worker answers while the main thread is still laying out.
            if (slices >= 2) await worker.promise;

            await Bun.sleep(0);
          },
          // Every slice runs out after one tick.
          budgetMs: 0,
          signal,
        }).finally(() => {
          mainSettled.resolve();
        }),
      timeoutMs: 1_500,
      wait,
    });

    timers[0]?.fire();
    await Bun.sleep(1);
    worker.resolve(fromWorker);

    expect(await result).toBe(fromWorker);

    // The main-thread run stops (the test times out if it never does), and slices no more.
    await mainSettled.promise;
    const stoppedAt = slices;
    await Bun.sleep(5);

    expect(slices).toBe(stoppedAt);
  });

  test("uses the main thread where there is no worker", async () => {
    const { wait, timers } = manualWait();

    const result = await computeLayout(documents, {
      inWorker: null,
      onMainThread: async () => fromMain,
      timeoutMs: 1_500,
      wait,
    });

    expect(result).toBe(fromMain);
    expect(timers).toHaveLength(0);
  });

  test("answers null, for the canvas's own layout, when the main thread fails too", async () => {
    const { wait } = manualWait();

    const result = await computeLayout(documents, {
      inWorker: () => Promise.reject(new Error("No layout worker.")),
      onMainThread: () => Promise.reject(new Error("broken")),
      timeoutMs: 1_500,
      wait,
    });

    expect(result).toBeNull();
  });
});
