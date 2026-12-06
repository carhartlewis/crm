import type { JevClient, JevRequest } from "@comp/memory/jev";
import { Effect } from "effect";
import { storeCall } from "../../../../platform/failures.ts";

/** Jev and the Redis cache of its answers, for `control-link` (spec 8.6). */

export interface LinkCache {
  readonly get: (key: string) => Promise<string | null>;
  readonly set: (key: string, value: string, ttlSeconds: number) => Promise<void>;
}

const JEV_TIMEOUT_MS = 10_000;

/** A cached answer; null when none is kept. */
export const cachedAnswer = (cache: LinkCache, key: string) =>
  storeCall("hub.controlLink.cacheGet", () => cache.get(key));

/** Keeps an answer for `ttlSeconds`. */
export const keepAnswer = (cache: LinkCache, key: string, value: string, ttlSeconds: number) =>
  storeCall("hub.controlLink.cacheSet", () => cache.set(key, value, ttlSeconds));

/** Jev's answer within 10 seconds; null when it failed or did not answer in time (never rejects). */
export const askJev = (jev: JevClient, request: JevRequest) =>
  Effect.promise(() => jev.decide(request, AbortSignal.timeout(JEV_TIMEOUT_MS)).catch(() => null));
