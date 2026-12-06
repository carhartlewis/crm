import { Invalid, type NoActiveWorkspace, type NotFound } from "@comp/core/api";
import {
  canEditView,
  isSavedViewEntity,
  isSavedViewId,
  viewName,
  viewQuery,
} from "@comp/core/views";
import { Context, Effect, Layer } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { type Actor, notFound, type TxId, verifiedWorkspace } from "../records/record-writes.ts";
import { type SavedViewPatch, SavedViewStore, type SavedViewTx } from "./saved-views-store.ts";

type Write<E = never> = Effect.Effect<TxId, NoActiveWorkspace | Invalid | E>;

export interface SavedViewsService {
  readonly create: (
    actor: Actor,
    input: {
      id: string;
      entity: string;
      name: string;
      query: string;
      shared?: boolean | undefined;
    },
  ) => Write;
  readonly update: (
    actor: Actor,
    id: string,
    input: {
      name?: string | undefined;
      query?: string | undefined;
      shared?: boolean | undefined;
    },
  ) => Write<NotFound>;
  readonly remove: (actor: Actor, id: string) => Write<NotFound>;
}

/** The view when the caller may change it; otherwise it is not found. */
const editable = Effect.fnUntraced(function* (
  tx: SavedViewTx,
  workspaceId: string,
  id: string,
  userId: string,
) {
  const view = yield* tx.get(workspaceId, id);

  if (!view || !canEditView(view, userId)) return yield* notFound("View");

  return view;
});

/**
 * Saved views: the caller owns what they create. A personal view is seen and changed only by
 * its owner (to anyone else it doesn't exist); a shared one by every member, though only its
 * owner decides who sees it.
 */
export class SavedViews extends Context.Service<SavedViews, SavedViewsService>()(
  "@comp/api/saved-views/SavedViews",
) {
  /** Needs a `SavedViewStore`. */
  static readonly layer = Layer.effect(
    SavedViews,
    Effect.gen(function* () {
      const store = yield* SavedViewStore;

      /** Membership check, `apply` and the txid in one transaction. */
      const write = <E>(
        actor: Actor,
        apply: (workspaceId: string, tx: SavedViewTx) => Effect.Effect<void, E>,
      ) =>
        store
          .transact((tx) =>
            Effect.flatMap(verifiedWorkspace(tx.isMember, actor), (workspaceId) =>
              apply(workspaceId, tx),
            ),
          )
          .pipe(Effect.map(({ txid }): TxId => ({ txid })));

      const create = Effect.fn("SavedViews.create")(function* (
        actor: Actor,
        input: Parameters<SavedViewsService["create"]>[1],
      ) {
        if (!isSavedViewId(input.id)) {
          return yield* new Invalid({ message: "That view id is not valid" });
        }

        if (!isSavedViewEntity(input.entity)) {
          return yield* new Invalid({ message: "Views are for companies, contacts and deals" });
        }

        const name = viewName(input.name);

        if (!name.ok) return yield* new Invalid({ message: name.message });

        const query = viewQuery(input.query);

        if (!query.ok) return yield* new Invalid({ message: query.message });

        return yield* write(
          actor,
          Effect.fnUntraced(function* (workspaceId: string, tx: SavedViewTx) {
            if (yield* tx.exists(input.id)) {
              return yield* new Invalid({ message: "A view with this id already exists" });
            }

            yield* tx.insert({
              id: input.id,
              workspaceId,
              ownerId: actor.userId,
              entity: input.entity,
              name: name.value,
              shared: input.shared ?? false,
              query: query.value,
            });
          }),
        );
      }, dieOnStoreError);

      const update = Effect.fn("SavedViews.update")(function* (
        actor: Actor,
        id: string,
        input: Parameters<SavedViewsService["update"]>[2],
      ) {
        if (!isSavedViewId(id)) return yield* notFound("View");

        const patch: { -readonly [K in keyof SavedViewPatch]: SavedViewPatch[K] } = {};

        if (input.name !== undefined) {
          const name = viewName(input.name);

          if (!name.ok) return yield* new Invalid({ message: name.message });

          patch.name = name.value;
        }

        if (input.query !== undefined) {
          const query = viewQuery(input.query);

          if (!query.ok) return yield* new Invalid({ message: query.message });

          patch.query = query.value;
        }

        if (input.shared !== undefined) patch.shared = input.shared;

        return yield* write(
          actor,
          Effect.fnUntraced(function* (workspaceId: string, tx: SavedViewTx) {
            const view = yield* editable(tx, workspaceId, id, actor.userId);

            if (
              patch.shared !== undefined &&
              patch.shared !== view.shared &&
              view.ownerId !== actor.userId
            ) {
              return yield* new Invalid({
                message: "Only the person who made this view can change who sees it",
              });
            }

            yield* tx.update(workspaceId, id, patch);
          }),
        );
      }, dieOnStoreError);

      const remove = Effect.fn("SavedViews.remove")(function* (actor: Actor, id: string) {
        if (!isSavedViewId(id)) return yield* notFound("View");

        return yield* write(
          actor,
          Effect.fnUntraced(function* (workspaceId: string, tx: SavedViewTx) {
            yield* editable(tx, workspaceId, id, actor.userId);
            yield* tx.remove(workspaceId, id);
          }),
        );
      }, dieOnStoreError);

      return SavedViews.of({ create, update, remove });
    }),
  );
}
