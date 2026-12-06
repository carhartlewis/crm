/** In-memory `SavedViewStore` for tests (ADR 0062). */
import { Effect, Semaphore } from "effect";
import type { SavedViewRow, SavedViewStoreService } from "./saved-views-store.ts";

/** Members are `workspaceId:userId` pairs; a transaction whose effect fails changes nothing. */
export function createMemorySavedViewStore(members: Iterable<string>) {
  const memberships = new Set(members);
  const permit = Semaphore.makeUnsafe(1);
  let views = new Map<string, SavedViewRow>();
  let txid = 3000;

  const store: SavedViewStoreService = {
    transact: (fn) =>
      permit.withPermits(1)(
        Effect.gen(function* () {
          const draft = new Map(views);

          const inWorkspace = (workspaceId: string, id: string) => {
            const row = draft.get(id);

            return row?.workspaceId === workspaceId ? row : null;
          };

          const result = yield* fn({
            isMember: (workspaceId, userId) =>
              Effect.sync(() => memberships.has(`${workspaceId}:${userId}`)),
            exists: (id) => Effect.sync(() => draft.has(id)),
            get: (workspaceId, id) => Effect.sync(() => inWorkspace(workspaceId, id)),
            insert: (row) =>
              Effect.sync(() => {
                draft.set(row.id, row);
              }),
            update: (workspaceId, id, patch) =>
              Effect.sync(() => {
                const row = inWorkspace(workspaceId, id);

                if (row) draft.set(id, { ...row, ...patch });
              }),
            remove: (workspaceId, id) =>
              Effect.sync(() => {
                if (inWorkspace(workspaceId, id)) draft.delete(id);
              }),
          });

          views = draft;
          txid += 1;

          return { result, txid };
        }),
      ),
  };

  return { store, views: () => views };
}
