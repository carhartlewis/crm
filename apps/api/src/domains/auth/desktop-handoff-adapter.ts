/** The desktop handoff's Promise APIs as named effects (ADR 0062): KV storage and SHA-256. */
import { sha256 } from "@comp/core/auth/desktop-handoff";
import type { Kv } from "@comp/core/kv";
import { Effect } from "effect";
import { AuthError } from "./errors.ts";

/** The KV calls the handoff makes; a storage failure is an `AuthError`. */
export interface HandoffKv {
  readonly increment: (key: string, windowSeconds: number) => Effect.Effect<number, AuthError>;
  readonly get: (key: string) => Effect.Effect<string | null, AuthError>;
  readonly set: (key: string, value: string, ttlSeconds: number) => Effect.Effect<void, AuthError>;
  /** Reads and deletes the key in one step. */
  readonly take: (key: string) => Effect.Effect<string | null, AuthError>;
}

const call = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new AuthError({ cause }) });

export const handoffKv = (kv: Kv): HandoffKv => ({
  increment: (key, windowSeconds) => call(() => kv.increment(key, windowSeconds)),
  get: (key) => call(() => kv.get(key)),
  set: (key, value, ttlSeconds) => call(() => kv.set(key, value, ttlSeconds)),
  take: (key) => call(() => kv.take(key)),
});

/** The hex SHA-256 of `text`; Web Crypto's digest does not reject for a string. */
export const digest = (text: string) => Effect.promise(() => sha256(text));
