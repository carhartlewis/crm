/**
 * The port for where memory lives (ADR 0014, 0062): Supermemory, which stores the sources and
 * extracts the facts, and context.dev, which reads a website for research. Either can be off.
 * `memory-backend-adapter.ts` wraps their Promise clients; tests give an in-memory store.
 */
import type { BrandResearch } from "@comp/core/brand";
import type {
  FactPage,
  GraphSource,
  MemoryProfile,
  MemorySource,
  SearchHit,
  SearchRequest,
  SourceDetail,
  SourceSummary,
} from "@comp/memory";
import { createSupermemoryStore } from "@comp/memory/supermemory";
import { Context, Effect, Layer, Option, Redacted } from "effect";
import { AppConfig } from "../../config.ts";
import { Brand } from "../../platform/brand.ts";
import type { StoreError } from "../../platform/failures.ts";
import { backendStore, deploymentPrefix, websiteResearch } from "./memory-backend-adapter.ts";

type Call<A> = Effect.Effect<A, StoreError>;

/** The Supermemory store's calls, each one effect. */
export interface BackendStore {
  readonly describeNamespace: (namespace: string, supportingContext: string) => Call<void>;
  /** Adds the source, or replaces the one with the same id. Safe to retry. */
  readonly putSource: (namespace: string, source: MemorySource) => Call<void>;
  readonly deleteSource: (namespace: string, sourceId: string) => Call<void>;
  readonly listSources: (namespace: string, limit: number) => Call<readonly SourceSummary[]>;
  readonly getSource: (namespace: string, sourceId: string) => Call<SourceDetail | null>;
  readonly listFacts: (
    namespace: string,
    page: { cursor: string | null; limit: number },
  ) => Call<FactPage>;
  readonly search: (namespace: string, request: SearchRequest) => Call<readonly SearchHit[]>;
  readonly profile: (namespace: string) => Call<MemoryProfile>;
  readonly forgetFacts: (namespace: string, factIds: readonly string[]) => Call<number>;
  readonly graph: (namespace: string, limit: number) => Call<readonly GraphSource[]>;
  readonly deleteNamespace: (namespace: string) => Call<void>;
}

export interface MemoryBackendService {
  /** In front of every namespace: one deployment's memories never meet another's. */
  readonly prefix: string;
  /** Null turns memory off: reads are empty and writes fail with a clear message. */
  readonly store: BackendStore | null;
  /** Reads a website for research; null without a context.dev key. */
  readonly research: ((website: string) => Call<BrandResearch | null>) | null;
}

/** Supermemory's API key when memory is on: set and not blank. */
export const supermemoryKey = (key: Option.Option<Redacted.Redacted>) =>
  Option.filter(key, (value) => Redacted.value(value) !== "");

export class MemoryBackend extends Context.Service<MemoryBackend, MemoryBackendService>()(
  "@comp/api/memory/MemoryBackend",
) {
  /** Supermemory with `SUPERMEMORY_API_KEY`, and context.dev's research through `Brand`. */
  static readonly layer = Layer.effect(
    MemoryBackend,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const brand = yield* Brand;
      const key = supermemoryKey(config.supermemoryApiKey);

      const prefix = yield* Option.match(config.memoryPrefix, {
        onSome: Effect.succeed,
        onNone: () => deploymentPrefix(config.authUrl.origin),
      });

      yield* Effect.logInfo(
        `memory: ${Option.isSome(key) ? `supermemory (${prefix})` : "off"}, research: ${brand ? "context.dev" : "off"}`,
      );

      return {
        prefix,
        store: Option.match(key, {
          onSome: (apiKey) =>
            backendStore(createSupermemoryStore({ apiKey: Redacted.value(apiKey) })),
          onNone: () => null,
        }),
        research: brand ? websiteResearch(brand) : null,
      };
    }),
  );
}
