import { CompApi, CurrentSession, CurrentUser } from "@comp/core/api";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import type { Actor } from "../services/record-writes.ts";
import { TrustCenter } from "../services/trust-center/TrustCenter.ts";

/**
 * The trust center endpoints (spec 9.7, 11): the publish state, the claims, the content that
 * publishing now would show, publish and withdraw. Every write returns its txid.
 */

const actor = Effect.gen(function* () {
  const user = yield* CurrentUser;
  const session = yield* CurrentSession;

  return { userId: user.id, activeWorkspaceId: session.activeWorkspaceId } satisfies Actor;
});

const as = <A, E, R>(fn: (who: Actor) => Effect.Effect<A, E, R>) => Effect.flatMap(actor, fn);

export const TrustCenterHandlers = HttpApiBuilder.group(
  CompApi,
  "trustCenter",
  Effect.fn(function* (handlers) {
    const trust = yield* TrustCenter;

    return handlers
      .handle("state", () => as(trust.state))
      .handle("claims", ({ query }) => as((who) => trust.claims(who, query)))
      .handle("content", () => as(trust.content))
      .handle("publish", () => as(trust.publish))
      .handle("withdraw", () => as(trust.withdraw));
  }),
);
