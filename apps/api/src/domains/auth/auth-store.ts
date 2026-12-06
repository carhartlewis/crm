/**
 * The SQL better-auth's hooks and the MCP gateway need beyond better-auth itself (ADR 0062).
 * `auth-store-pg.ts` is the Postgres adapter.
 */
import type { GoogleGrant } from "@comp/core/auth";
import { Context, Effect, Layer } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import { Postgres } from "../../platform/postgres.ts";
import { pgAuthStore } from "./auth-store-pg.ts";

type Call<A> = Effect.Effect<A, StoreError>;

export interface AuthStoreService {
  /** Keeps the member's mailbox (ADR 0041) in step with a Google grant. */
  readonly saveMailbox: (grant: GoogleGrant) => Call<void>;
  /** Pauses the browser sign-ins a removed member saved (ADR 0058). */
  readonly pauseSignins: (workspaceId: string, userId: string) => Call<void>;
  readonly isMember: (workspaceId: string, userId: string) => Call<boolean>;
  /** Connects or disconnects the member's Google Mail (`mail-connection-pg.ts`). */
  readonly setMailConnection: (userId: string, connect: boolean) => Call<void>;
}

export class AuthStore extends Context.Service<AuthStore, AuthStoreService>()(
  "@comp/api/auth/AuthStore",
) {
  /** The Postgres adapter, on the shared pool. */
  static readonly layer = Layer.effect(
    AuthStore,
    Effect.gen(function* () {
      return pgAuthStore(yield* Postgres);
    }),
  );
}
