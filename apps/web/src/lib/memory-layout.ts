import type { LayoutRun } from "@comp/ui/patterns/memory-graph-layout";
import {
  decodePositions,
  type GraphPosition,
  type GraphPositions,
  type LayoutDocument,
  type LayoutRequest,
  type LayoutResponse,
} from "@comp/ui/patterns/memory-graph-layout-protocol";
import { Option, Schema } from "effect";

/**
 * Memory graph layouts, made off the main thread and kept, so a Knowledge tab paints its graph
 * with no layout work: positions come from a worker when the tab is warmed, and after that from
 * where the nodes came to rest last time (drags and new sources included).
 */

/** A record's layout, with the signature of the node ids it covers. */
export interface LayoutEntry {
  readonly signature: string;
  readonly positions: GraphPositions;
}

/** Every node id in a graph, sources then their facts. */
export function graphNodeIds(documents: readonly LayoutDocument[]) {
  return documents.flatMap((document) => [
    document.id,
    ...document.memories.map((memory) => memory.id),
  ]);
}

/** A short signature of a set of node ids (order does not matter): count plus FNV-1a hash. */
export function graphSignature(ids: Iterable<string>) {
  const sorted = [...ids].toSorted();
  let hash = 0x81_1c_9d_c5;

  for (const id of sorted) {
    for (let index = 0; index < id.length; index++) {
      hash = Math.imul(hash ^ id.charCodeAt(index), 0x01_00_01_93);
    }

    // A separator, so ["ab", "c"] and ["a", "bc"] differ.
    hash = Math.imul(hash ^ 0x2c, 0x01_00_01_93);
  }

  return `${sorted.length}-${(hash >>> 0).toString(36)}`;
}

/**
 * How well a kept layout fits a graph: every node placed, some (new sources since, which the
 * canvas settles in around the rest), or none (lay it out afresh).
 */
export function layoutFit(
  entry: LayoutEntry | undefined,
  ids: readonly string[],
  signature: string,
): "exact" | "partial" | "none" {
  if (!entry) return "none";

  if (entry.signature === signature) return "exact";

  return ids.some((id) => entry.positions.has(id)) ? "partial" : "none";
}

/** The parts of `localStorage` the cache uses, so tests can pass their own. */
export interface LayoutStorage {
  readonly getItem: (key: string) => string | null;
  readonly setItem: (key: string, value: string) => void;
  readonly removeItem: (key: string) => void;
}

const STORAGE_PREFIX = "comp:memory-layout:v1:";
const STORAGE_INDEX = `${STORAGE_PREFIX}index`;

/** A stored layout: the signature, the ids, and their positions as one flat x, y list. */
const decodeStored = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      s: Schema.String,
      ids: Schema.Array(Schema.String),
      xy: Schema.Array(Schema.Finite),
    }),
  ),
);

/** Stored keys, most recently saved first. */
const decodeIndex = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.String)));

/** Stored positions keep a tenth of a world unit: invisible once fitted, and shorter. */
const round = (value: number) => Math.round(value * 10) / 10;

function serialise(entry: LayoutEntry) {
  const ids = [...entry.positions.keys()];

  const xy = ids.flatMap((id) => {
    const position = entry.positions.get(id);

    return [round(position?.x ?? 0), round(position?.y ?? 0)];
  });

  return JSON.stringify({ s: entry.signature, ids, xy });
}

function parse(text: string): LayoutEntry | undefined {
  return Option.getOrUndefined(
    Option.flatMap(decodeStored(text), ({ s, ids, xy }) => {
      if (xy.length !== ids.length * 2) return Option.none();

      const positions = new Map<string, GraphPosition>();

      ids.forEach((id, index) =>
        positions.set(id, { x: xy[index * 2] ?? 0, y: xy[index * 2 + 1] ?? 0 }),
      );

      return Option.some({ signature: s, positions });
    }),
  );
}

export interface LayoutCacheOptions {
  /** Records kept in memory, least recently used out first. */
  readonly capacity?: number;
  /** Where layouts outlive a reload; null keeps them in memory only. */
  readonly storage?: LayoutStorage | null;
  /** Records kept in storage, least recently saved out first. */
  readonly storedCapacity?: number;
  /** Runs storage writes off the hot path (the browser's idle time). */
  readonly schedule?: (work: () => void) => void;
}

/**
 * Layouts by record, least recently used out first, also saved to storage when there is one.
 * Storage can be missing, full or blocked (private windows): every access is guarded, and the
 * cache then works from memory alone.
 */
export function createLayoutCache({
  capacity = 32,
  storage = null,
  storedCapacity = 16,
  schedule = (work) => work(),
}: LayoutCacheOptions = {}) {
  const memory = new Map<string, LayoutEntry>();

  const remember = (key: string, entry: LayoutEntry) => {
    memory.delete(key);
    memory.set(key, entry);

    for (const oldest of memory.keys()) {
      if (memory.size <= capacity) break;

      memory.delete(oldest);
    }
  };

  const save = (key: string, entry: LayoutEntry) => {
    if (!storage) return;

    try {
      const stored = Option.getOrElse(decodeIndex(storage.getItem(STORAGE_INDEX) ?? ""), () => []);
      const index = [key, ...stored.filter((other) => other !== key)];

      for (const evicted of index.splice(storedCapacity)) {
        storage.removeItem(STORAGE_PREFIX + evicted);
      }

      storage.setItem(STORAGE_PREFIX + key, serialise(entry));
      storage.setItem(STORAGE_INDEX, JSON.stringify(index));
    } catch {
      // Full or blocked storage: the layout stays in memory for this session.
    }
  };

  const load = (key: string) => {
    try {
      const text = storage?.getItem(STORAGE_PREFIX + key);

      return text ? parse(text) : undefined;
    } catch {
      return undefined;
    }
  };

  return {
    get(key: string): LayoutEntry | undefined {
      const entry = memory.get(key) ?? load(key);

      if (entry) remember(key, entry);

      return entry;
    },
    set(key: string, entry: LayoutEntry) {
      remember(key, entry);
      schedule(() => save(key, entry));
    },
  };
}

export type LayoutCache = ReturnType<typeof createLayoutCache>;

/** A worker as the layout client uses it: a `Worker` in the browser, a stand-in in tests. */
export interface LayoutWorker {
  readonly post: (request: LayoutRequest) => void;
  /** Answers arrive through `onAnswer`; a failed worker (load, CSP, crash) calls `onError`. */
  readonly listen: (onAnswer: (response: LayoutResponse) => void, onError: () => void) => void;
  readonly terminate: () => void;
}

/**
 * Lays graphs out in one worker, started on first use. If it can't start or fails, every
 * waiting job and later one rejects, and callers fall back to the main thread.
 */
export function createLayoutWorkerClient(createWorker: () => LayoutWorker) {
  // Undefined until started; null once it has failed.
  let worker: LayoutWorker | null | undefined;
  let nextId = 1;

  const waiting = new Map<
    number,
    { resolve: (positions: GraphPositions) => void; reject: (error: Error) => void }
  >();

  const fail = () => {
    worker?.terminate();
    worker = null;

    for (const job of waiting.values()) job.reject(new Error("The layout worker failed."));

    waiting.clear();
  };

  const answer = (response: LayoutResponse) => {
    const job = waiting.get(response.id);

    if (!job) return;

    waiting.delete(response.id);

    if ("error" in response) job.reject(new Error(response.error));
    else job.resolve(decodePositions(response.ids, response.xy));
  };

  const start = () => {
    if (worker !== undefined) return worker;

    try {
      worker = createWorker();
      worker.listen(answer, fail);
    } catch {
      worker = null;
    }

    return worker;
  };

  return {
    layout(documents: readonly LayoutDocument[]): Promise<GraphPositions> {
      const running = start();

      if (!running) return Promise.reject(new Error("No layout worker."));

      const id = nextId++;

      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        running.post({ id, documents });
      });
    },
  };
}

export interface SliceOptions {
  readonly createRun: (documents: readonly LayoutDocument[]) => LayoutRun;
  readonly now: () => number;
  /** Gives the main thread back (input, paint) between slices. */
  readonly yieldToMain: () => Promise<void>;
  /** Longest slice, in ms: well inside a frame. */
  readonly budgetMs: number;
  /** Stops the run between slices (the worker answered first): it rejects. */
  readonly signal?: AbortSignal;
}

/** The same layout on the main thread, in slices, for when there's no worker. */
export async function layOutInSlices(
  documents: readonly LayoutDocument[],
  { createRun, now, yieldToMain, budgetMs, signal }: SliceOptions,
) {
  const run = createRun(documents);

  for (;;) {
    signal?.throwIfAborted();

    const start = now();

    if (run.step(() => now() - start >= budgetMs)) return run.positions();

    // oxlint-disable-next-line no-await-in-loop -- slices are sequential by design.
    await yieldToMain();
  }
}

export interface ComputeLayoutOptions {
  /** The worker's layout, or null where workers are unavailable. */
  readonly inWorker: ((documents: readonly LayoutDocument[]) => Promise<GraphPositions>) | null;
  /** The sliced layout; `signal` aborts once another answer won, so it stops taking slices. */
  readonly onMainThread: (
    documents: readonly LayoutDocument[],
    signal: AbortSignal,
  ) => Promise<GraphPositions>;
  /** How long the worker may take before the main thread starts too. */
  readonly timeoutMs: number;
  /** Resolves after `ms`, unless `signal` aborts first. */
  readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
}

/**
 * Positions for a graph laid out from scratch, or null to let the canvas lay it out itself.
 * The worker goes first; if it fails, or takes longer than `timeoutMs`, the main thread lays
 * the graph out in slices too and the first answer wins. Never rejects.
 */
export function computeLayout(
  documents: readonly LayoutDocument[],
  { inWorker, onMainThread, timeoutMs, wait }: ComputeLayoutOptions,
): Promise<GraphPositions | null> {
  const mainThread = (signal: AbortSignal) => onMainThread(documents, signal).catch(() => null);

  if (!inWorker) return mainThread(new AbortController().signal);

  return new Promise((resolve) => {
    const timer = new AbortController();
    let fallback: Promise<GraphPositions | null> | undefined;

    // The first answer wins; later ones resolve nothing, and a main-thread run still going stops.
    const finish = (positions: GraphPositions | null) => {
      timer.abort();
      resolve(positions);
    };

    const fallBack = () => {
      fallback ??= mainThread(timer.signal);
      void fallback.then(finish);
    };

    void wait(timeoutMs, timer.signal).then(() => (timer.signal.aborted ? undefined : fallBack()));

    inWorker(documents).then(finish, fallBack);
  });
}
