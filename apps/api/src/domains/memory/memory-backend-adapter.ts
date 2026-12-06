/**
 * The Promise clients behind `MemoryBackend` (ADR 0062): Supermemory's store, context.dev's
 * research and the deployment's namespace prefix, each call one named effect.
 */
import type { CompanyResearcher } from "@comp/core/brand";
import { type MemoryStore, memoryPrefix } from "@comp/memory";
import { Effect } from "effect";
import { storeCall } from "../../platform/failures.ts";
import type { BackendStore } from "./memory-backend.ts";

/** Any `MemoryStore` (Supermemory, or `@comp/memory/testing`'s in tests) as effects. */
export const backendStore = (store: MemoryStore): BackendStore => ({
  describeNamespace: (namespace, supportingContext) =>
    storeCall("memory.store.describeNamespace", () =>
      store.describeNamespace(namespace, supportingContext),
    ),
  putSource: (namespace, source) =>
    storeCall("memory.store.putSource", () => store.putSource(namespace, source)),
  deleteSource: (namespace, sourceId) =>
    storeCall("memory.store.deleteSource", () => store.deleteSource(namespace, sourceId)),
  listSources: (namespace, limit) =>
    storeCall("memory.store.listSources", () => store.listSources(namespace, limit)),
  getSource: (namespace, sourceId) =>
    storeCall("memory.store.getSource", () => store.getSource(namespace, sourceId)),
  listFacts: (namespace, page) =>
    storeCall("memory.store.listFacts", () => store.listFacts(namespace, page)),
  search: (namespace, request) =>
    storeCall("memory.store.search", () => store.search(namespace, request)),
  profile: (namespace) => storeCall("memory.store.profile", () => store.profile(namespace)),
  forgetFacts: (namespace, factIds) =>
    storeCall("memory.store.forgetFacts", () => store.forgetFacts(namespace, factIds)),
  graph: (namespace, limit) => storeCall("memory.store.graph", () => store.graph(namespace, limit)),
  deleteNamespace: (namespace) =>
    storeCall("memory.store.deleteNamespace", () => store.deleteNamespace(namespace)),
});

/** context.dev's research of a website; null when it found nothing. */
export const websiteResearch = (researcher: CompanyResearcher) => (website: string) =>
  storeCall("memory.research", () => researcher.research(website));

/** The namespace prefix of a deployment, from its origin: a hash, which can't fail. */
export const deploymentPrefix = (origin: string) => Effect.promise(() => memoryPrefix(origin));
