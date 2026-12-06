/** Work that follows a committed record write, off the request path. */
import { Context, Effect, Layer } from "effect";
import { Hub } from "../hub/hub.ts";
import type { Actor } from "./record-writes.ts";

export interface RecordEventsService {
  /** A new contact's `contact.created` workflow event committed (spec 4.5); not a merge. */
  readonly contactCreated: (actor: Actor, contactId: string) => Effect.Effect<void>;
  /** A deal's `deal.created` workflow event committed. */
  readonly dealCreated: (actor: Actor, dealId: string) => Effect.Effect<void>;
  /** A deal's `deal.stage_changed` workflow event committed. */
  readonly dealStageChanged: (actor: Actor, dealId: string) => Effect.Effect<void>;
}

export class RecordEvents extends Context.Service<RecordEvents, RecordEventsService>()(
  "@comp/api/records/RecordEvents",
) {
  /** Each committed event wakes the hub's dispatcher, which starts the workflows on it. */
  static readonly layer = Layer.effect(
    RecordEvents,
    Effect.gen(function* () {
      const hub = yield* Hub;

      const contactCreated = Effect.fn("RecordEvents.contactCreated")(function* () {
        yield* hub.wake();
      });

      const dealCreated = Effect.fn("RecordEvents.dealCreated")(function* () {
        yield* hub.wake();
      });

      const dealStageChanged = Effect.fn("RecordEvents.dealStageChanged")(function* () {
        yield* hub.wake();
      });

      return RecordEvents.of({ contactCreated, dealCreated, dealStageChanged });
    }),
  );
}
