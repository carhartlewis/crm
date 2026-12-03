import type { MemoryGraph } from "@comp/core/api";
import { whenIdle } from "@comp/ui/lib/when-idle";
import {
  type GraphPositions,
  type LayoutDocument,
  layoutDocuments,
  type LayoutResponse,
} from "@comp/ui/patterns/memory-graph-layout-protocol";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { memoryKeys, type MemoryTarget } from "../../lib/memory.ts";
import { syncedMemoryGraph } from "../../lib/memory-graph.ts";
import {
  computeLayout,
  createLayoutCache,
  createLayoutWorkerClient,
  graphNodeIds,
  graphSignature,
  layoutFit,
  layOutInSlices,
} from "../../lib/memory-layout.ts";
import { loadMemoryRows } from "../../lib/memory-sync.ts";
import layoutWorkerUrl from "worker:./memory-layout.worker.ts";

/** How long the worker may take before the main thread lays the graph out too. */
const WORKER_TIMEOUT_MS = 1_500;

/** A main-thread slice: well inside a 60 Hz frame. */
const SLICE_MS = 8;

/** No positions: the canvas lays the graph out itself (the last resort). */
const NO_POSITIONS: GraphPositions = new Map();

/** Layouts by record, in memory and in this browser's storage (a per-device convenience). */
const layouts = createLayoutCache({
  storage: {
    getItem: (key) => localStorage.getItem(key),
    setItem: (key, value) => localStorage.setItem(key, value),
    removeItem: (key) => localStorage.removeItem(key),
  },
  schedule: (work) => void whenIdle(work),
});

/**
 * The worker's URL. Bun's dev server hands an absolute asset path, and bakes `import.meta.url`
 * to the source file; a build hands a path beside this chunk.
 */
const workerHref = () =>
  new URL(layoutWorkerUrl, layoutWorkerUrl.startsWith("/") ? location.href : import.meta.url).href;

const worker = createLayoutWorkerClient(() => {
  const instance = new Worker(workerHref(), { type: "module", name: "memory-layout" });

  return {
    post: (request) => instance.postMessage(request, []),
    listen: (onAnswer, onError) => {
      instance.addEventListener("message", (event: MessageEvent<LayoutResponse>) =>
        onAnswer(event.data),
      );
      instance.addEventListener("error", onError);
      instance.addEventListener("messageerror", onError);
    },
    terminate: () => instance.terminate(),
  };
});

const layOutOnMainThread = async (documents: readonly LayoutDocument[], signal: AbortSignal) => {
  // Loaded only for this fallback; the library it uses is already in the graph's chunk.
  const { createLayoutRun } = await import("@comp/ui/patterns/memory-graph-layout");

  return layOutInSlices(documents, {
    createRun: createLayoutRun,
    now: () => performance.now(),
    yieldToMain: () => new Promise((resolve) => setTimeout(resolve, 0)),
    budgetMs: SLICE_MS,
    signal,
  });
};

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);

    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  });

const recordKey = (userId: string, workspaceId: string, target: MemoryTarget) =>
  memoryKeys.target(userId, workspaceId, target).join(":");

const layoutKey = (userId: string, workspaceId: string, target: MemoryTarget, signature: string) =>
  [...memoryKeys.target(userId, workspaceId, target), "layout", signature] as const;

/** The layout-relevant part of a memory graph: the same for the warm-up and the tab. */
export const graphLayoutDocuments = (graph: MemoryGraph | undefined) =>
  layoutDocuments(graph?.documents ?? []);

/**
 * Where a memory graph's nodes start, for the canvas. Kept positions answer at once: all of
 * them, or those of the known nodes when sources arrived since (the canvas settles the rest in).
 * Otherwise the worker lays the graph out. Keyed by the graph's node ids, so new sources make a
 * new query; the tab keeps its previous positions meanwhile (`keepRecordLayout`).
 */
export function memoryLayoutQuery(
  userId: string,
  workspaceId: string,
  target: MemoryTarget,
  documents: readonly LayoutDocument[],
) {
  const ids = graphNodeIds(documents);
  const signature = graphSignature(ids);
  const key = recordKey(userId, workspaceId, target);

  const kept = () => {
    if (ids.length === 0) return NO_POSITIONS;

    const entry = layouts.get(key);

    return layoutFit(entry, ids, signature) === "none" ? undefined : entry?.positions;
  };

  return queryOptions({
    queryKey: layoutKey(userId, workspaceId, target, signature),
    queryFn: async () => {
      const known = kept();

      if (known) return known;

      const positions = await computeLayout(documents, {
        inWorker: (graph) => worker.layout(graph),
        onMainThread: layOutOnMainThread,
        timeoutMs: WORKER_TIMEOUT_MS,
        wait,
      });

      if (!positions) return NO_POSITIONS;

      layouts.set(key, { signature, positions });

      return positions;
    },
    initialData: kept,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    // A layout is local work: it runs offline too.
    networkMode: "always",
  });
}

/** A layout query's record: its key without the graph's signature. */
const record = (key: readonly unknown[]) => JSON.stringify(key.slice(0, -1));

/**
 * While a new graph's layout query starts, keep showing the same record's previous positions
 * (never another record's). Never empty ones: an empty graph's (or the not-yet-loaded graph's)
 * would hand the canvas empty seeds, and it would lay the graph out on the main thread.
 */
export function keepRecordLayout(
  previous: GraphPositions | undefined,
  previousQuery: { readonly queryKey: readonly unknown[] } | undefined,
  queryKey: readonly unknown[],
) {
  return previous?.size && previousQuery && record(previousQuery.queryKey) === record(queryKey)
    ? previous
    : undefined;
}

/**
 * Lay out a memory's graph off the main thread before its tab opens, so the tab paints with no
 * layout work. The graph comes from the synced rows; their first sync starts here if no page has
 * started it. Titles don't move nodes, so the core needs none.
 */
export async function prefetchMemoryLayout(
  client: QueryClient,
  userId: string,
  workspaceId: string,
  target: MemoryTarget,
) {
  const rows = await loadMemoryRows(workspaceId, target);
  const graph = syncedMemoryGraph(workspaceId, target, rows, "");

  await client.prefetchQuery(
    memoryLayoutQuery(userId, workspaceId, target, graphLayoutDocuments(graph)),
  );
}

/**
 * Keep where the canvas's nodes came to rest (after a layout, new sources or a drag), so the
 * next open shows the picture as it was left. Applied after the current frame: the canvas
 * reports from inside its own layout work.
 */
export function rememberLayout(
  client: QueryClient,
  userId: string,
  workspaceId: string,
  target: MemoryTarget,
  positions: GraphPositions,
) {
  const signature = graphSignature(positions.keys());

  layouts.set(recordKey(userId, workspaceId, target), { signature, positions });
  setTimeout(
    () => client.setQueryData(layoutKey(userId, workspaceId, target, signature), positions),
    0,
  );
}
