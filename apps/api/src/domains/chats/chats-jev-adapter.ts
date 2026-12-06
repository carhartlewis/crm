/** The Jev adapter of `ChatsJev` (ADR 0062); interrupting a decision aborts its request. */
import type { JevClient } from "@comp/memory/jev";
import { Effect } from "effect";
import type { ChatsJevService } from "./chats-jev.ts";
import { JevUnavailable } from "./errors.ts";

export const jevCalls = (jev: JevClient): ChatsJevService => ({
  decide: (request) =>
    Effect.tryPromise({
      try: (signal) => jev.decide(request, signal),
      catch: (cause) => new JevUnavailable({ cause }),
    }),
});
