import { CompApi } from "@comp/core/api";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { TrustCenter } from "../domains/trust-center/trust-center.ts";
import { as } from "./actor.ts";

/**
 * The trust center endpoints (spec 9.7, 11): the publish state, the claims, the content that
 * publishing now would show, publish and withdraw. Every write returns its txid.
 */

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
