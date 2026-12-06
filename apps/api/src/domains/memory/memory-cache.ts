/**
 * Memory's Kv state: each memory's generation, which every write moves on; whether its copy is
 * fresh; and the knowledge cached under its generation. The Kv only speeds things up, so a Kv
 * failure is logged and the store answers instead.
 */
import type { Knowledge } from "@comp/core/api";
import { Clock, Effect, Fiber, FiberMap, Option } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import type { BackendStore } from "./memory-backend.ts";
import type { MemoryCore } from "./memory-core.ts";
import {
  allRead,
  CACHE_SECONDS,
  CACHE_SOFT_MS,
  decodeCachedKnowledge,
  FACT_LIMIT,
  freshKey,
  GENERATION_SECONDS,
  generationKey,
  knowledgeKey,
  SOURCE_LIMIT,
  toKnowledge,
} from "./memory-rules.ts";

/** A memory as its Knowledge tab shows it: three store reads. */
export const loadKnowledge = (memory: BackendStore, ns: string) =>
  Effect.all(
    [
      memory.profile(ns),
      memory.listFacts(ns, { cursor: null, limit: FACT_LIMIT }),
      memory.listSources(ns, SOURCE_LIMIT),
    ],
    { concurrency: "unbounded" },
  ).pipe(Effect.map(([profile, page, sources]) => toKnowledge(profile, page, sources)));

/** A Kv call that only speeds things up: a failure is logged, and the answer is null. */
export const kvQuietly = <A>(label: string, work: Effect.Effect<A, StoreError>) =>
  work.pipe(
    Effect.catch((error) =>
      Effect.as(Effect.logWarning(`memory: ${label} failed`, error.cause), null),
    ),
  );

/** `loads` holds the knowledge loads in flight, one per cache key. */
export function memoryCache(
  { kv, background }: MemoryCore,
  loads: FiberMap.FiberMap<string, Knowledge, StoreError>,
) {
  /** The memory's generation; null when the Kv can't say, and then nothing is cached. */
  const generation = (ns: string) =>
    kvQuietly(
      "reading a generation",
      Effect.map(kv.get(generationKey(ns)), (value) => Number(value ?? 0)),
    );

  /**
   * After a write: the copy is out of date, so the next look refreshes it, and the memory moves
   * to a new generation, past its cached knowledge. A generation that starts over (its key
   * expired) could meet knowledge cached under the same number before, so that is dropped.
   */
  const markStale = (ns: string) =>
    Effect.all(
      [
        kvQuietly("marking a copy stale", kv.delete(freshKey(ns))),
        kvQuietly(
          "starting a generation",
          Effect.flatMap(kv.increment(generationKey(ns), GENERATION_SECONDS), (next) =>
            kv.delete(knowledgeKey(ns, next)),
          ),
        ),
      ],
      { concurrency: "unbounded", discard: true },
    );

  /** Loads, and keeps the answer once every source is read. */
  const loadAndKeep = (key: string, load: Effect.Effect<Knowledge, StoreError>) =>
    Effect.tap(load, (value) =>
      allRead(value.sources)
        ? Effect.flatMap(Clock.currentTimeMillis, (at) =>
            kvQuietly(
              "caching knowledge",
              kv.set(key, JSON.stringify({ at, value }), CACHE_SECONDS),
            ),
          )
        : Effect.void,
    );

  /** Loads once per key at a time; concurrent callers share the load. */
  const reloadKnowledge = (key: string, load: Effect.Effect<Knowledge, StoreError>) =>
    Effect.suspend(() => {
      const running = FiberMap.getUnsafe(loads, key);

      return Option.isSome(running)
        ? Effect.succeed(running.value)
        : FiberMap.run(loads, key, loadAndKeep(key, load));
    }).pipe(Effect.flatMap(Fiber.join));

  /**
   * A read-through cache for knowledge, keyed by the memory's generation, which is read before
   * loading: a load that races a write is stored under the old generation, where no one looks.
   * Kept only once every source is read. Kv failures fall back to the store.
   */
  const cachedKnowledge = Effect.fnUntraced(function* (
    ns: string,
    load: Effect.Effect<Knowledge, StoreError>,
  ) {
    const current = yield* generation(ns);

    if (current === null) return yield* load;

    const key = knowledgeKey(ns, current);
    const raw = yield* kvQuietly("reading cached knowledge", kv.get(key));
    const hit = Option.getOrNull(decodeCachedKnowledge(raw));

    if (!hit) return yield* reloadKnowledge(key, load);

    if ((yield* Clock.currentTimeMillis) - hit.at > CACHE_SOFT_MS) {
      yield* background("memory: reloading cached knowledge failed", reloadKnowledge(key, load));
    }

    return hit.value;
  });

  /** Whether the memory's copy was refreshed in the last FRESH_SECONDS and not written since. */
  const isFresh = (ns: string) =>
    kv.get(freshKey(ns)).pipe(
      Effect.map((value) => value !== null),
      Effect.orElseSucceed(() => false),
    );

  /** `isFresh` for many memories in one Kv read. */
  const areFresh = (namespaces: readonly string[]) =>
    kv.getMany(namespaces.map(freshKey)).pipe(
      Effect.map((values) => values.map((value) => value !== null)),
      Effect.orElseSucceed(() => namespaces.map(() => false)),
    );

  return { kvQuietly, generation, markStale, cachedKnowledge, isFresh, areFresh };
}

export type MemoryCache = ReturnType<typeof memoryCache>;
