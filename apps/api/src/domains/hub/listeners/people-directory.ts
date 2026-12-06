import { Effect } from "effect";
import type { Listener, ListenerCtx } from "../listener.ts";
import { emitEvent } from "../writers/emit-pg.ts";
import { memberUsers, personOfMember } from "./people-directory-pg.ts";
import { step, unique } from "./run.ts";

/**
 * `people-directory` (spec 8.4): a member who joins gets a person, found by email (`source =
 * member`). A person a member added by hand first is linked to the account instead. Emits
 * `person.added` for a new row only.
 */

/** Links or adds the person of one member; true when it added one. */
const personForMember = Effect.fnUntraced(function* (ctx: ListenerCtx, userId: string) {
  const added = yield* personOfMember(ctx.tx, ctx.workspaceId, userId);

  if (added === null) return false;

  yield* emitEvent(ctx, { type: "person.added", subjectId: added, payload: { source: "member" } });

  return true;
});

export const peopleDirectory: Listener = {
  id: "people-directory",
  version: 1,
  events: ["member.joined"],
  emits: ["person.added"],
  apply: (events, _prepared, ctx) =>
    step(
      "people-directory",
      Effect.gen(function* () {
        // One member after another.
        for (const userId of unique(events.map((event) => event.subjectId))) {
          if (yield* personForMember(ctx, userId)) ctx.tally("people");
        }
      }),
    ),
  reconcile: (workspaceId, ctx) =>
    step(
      "people-directory",
      Effect.gen(function* () {
        // One member after another.
        for (const userId of yield* memberUsers(ctx.tx, workspaceId)) {
          yield* personForMember(ctx, userId);
        }
      }),
    ),
};
