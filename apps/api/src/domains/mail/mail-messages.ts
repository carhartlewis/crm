import { NotFound } from "@comp/core/api";
import { Context, Effect, Layer } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import type { AgentCaller } from "../memory/memory.ts";
import { MailBodies, type MailBody } from "./mail-bodies-adapter.ts";
import { MailStore } from "./mail-store.ts";

export interface MailMessagesService {
  /** One message's body, or `NotFound` when the caller may not read it. */
  readonly read: (
    caller: AgentCaller,
    id: string,
  ) => Effect.Effect<MailBody, NotFound | StoreError>;
  /** Bodies of the messages the caller may read, keyed by message id; the others are absent. */
  readonly many: (
    caller: AgentCaller,
    ids: readonly string[],
  ) => Effect.Effect<Map<string, MailBody>, StoreError>;
}

export class MailMessages extends Context.Service<MailMessages, MailMessagesService>()(
  "@comp/api/mail/MailMessages",
) {
  /** Needs `MailStore` and `MailBodies`. */
  static readonly layer = Layer.effect(
    MailMessages,
    Effect.gen(function* () {
      const store = yield* MailStore;
      const bodies = yield* MailBodies;

      const many = Effect.fn("MailMessages.many")(function* (
        caller: AgentCaller,
        ids: readonly string[],
      ) {
        if (ids.length === 0) return new Map<string, MailBody>();

        const rows = yield* store.bodies(caller, ids);

        const entries = yield* Effect.forEach(
          rows,
          (row) =>
            Effect.map(
              row.body_key
                ? bodies.read(row.body_key)
                : Effect.succeed<MailBody>({ text: row.text, html: row.html }),
              (body) => [row.id, body] as const,
            ),
          { concurrency: "unbounded" },
        );

        return new Map(entries);
      });

      const read = Effect.fn("MailMessages.read")(function* (caller: AgentCaller, id: string) {
        const body = (yield* many(caller, [id])).get(id);

        if (!body) return yield* new NotFound({ message: "Message unavailable." });

        return body;
      });

      return MailMessages.of({ read, many });
    }),
  );
}
