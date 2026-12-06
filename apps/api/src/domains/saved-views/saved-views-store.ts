/**
 * The port for saved views (ADR 0062). `saved-views-store-pg.ts` is the Postgres adapter and
 * `saved-views-store-memory.ts` the in-memory one for tests.
 */
import { Context, Effect, Layer } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import { Postgres } from "../../platform/postgres.ts";
import { pgSavedViewStore } from "./saved-views-store-pg.ts";

/** A saved view as the store reads it. */
export interface SavedViewRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly ownerId: string | null;
  readonly entity: string;
  readonly name: string;
  readonly shared: boolean;
  readonly query: string;
}

export interface SavedViewPatch {
  readonly name?: string;
  readonly query?: string;
  readonly shared?: boolean;
}

type Call<A> = Effect.Effect<A, StoreError>;

/** Row operations inside one transaction, scoped by workspace. */
export interface SavedViewTx {
  readonly isMember: (workspaceId: string, userId: string) => Call<boolean>;
  /** Whether any view has this id, in any workspace: ids are never reused. */
  readonly exists: (id: string) => Call<boolean>;
  readonly get: (workspaceId: string, id: string) => Call<SavedViewRow | null>;
  readonly insert: (row: SavedViewRow) => Call<void>;
  readonly update: (workspaceId: string, id: string, patch: SavedViewPatch) => Call<void>;
  readonly remove: (workspaceId: string, id: string) => Call<void>;
}

export interface SavedViewStoreService {
  /** Runs the effect `fn` makes in one transaction; a failure rolls it back. */
  readonly transact: <A, E, R>(
    fn: (tx: SavedViewTx) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<{ readonly result: A; readonly txid: number }, E | StoreError, R>;
}

export class SavedViewStore extends Context.Service<SavedViewStore, SavedViewStoreService>()(
  "@comp/api/saved-views/SavedViewStore",
) {
  /** The Postgres adapter, on the shared pool. */
  static readonly layer = Layer.effect(
    SavedViewStore,
    Effect.gen(function* () {
      return pgSavedViewStore(yield* Postgres);
    }),
  );
}
