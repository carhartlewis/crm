import type { TrustCenterContent } from "@comp/core/api";
import { DEDUPE_KEYS } from "@comp/core/events";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect, Option } from "effect";
import { storeCall } from "../../../platform/failures.ts";
import type { DbTx } from "../../../platform/txid.ts";
import { decodeTrustContent, sameTrustContent, shows } from "../../trust-center/content.ts";
import { readTrustContent } from "../../trust-center/content-pg.ts";
import { advisoryLock } from "./columns/locks-pg.ts";
import {
  deleteTrustClaims,
  insertTrustClaims,
  lockTrustCenter,
  lockTrustClaims,
  readClaimTargets,
  setTrustCenterStale,
  updateTrustClaims,
} from "./columns/trust-columns-pg.ts";
import { emitEvent, type WriteScope } from "./emit-pg.ts";
import { planClaims, trustLockKey } from "./trust-claims.ts";

/**
 * `TrustWriter` (spec 5.6, 9.7): the only writer of `trust_claim`, and of the published site's
 * `stale_at`, by the rule and plan of `trust-claims.ts`.
 *
 * A claim the published site shows that stops being eligible records `trust_center.claim_lost`,
 * keyed by the claim's `updated_at` at the loss, so a rerun records nothing new. The site is
 * stale while publishing now would change it. `TrustCenter.publish` publishes through
 * `publishTrustContent`, a library call in its own transaction (spec 5.6).
 */

/** The content publishing would show now. */
const currentContent = (tx: DbTx, workspaceId: string) =>
  storeCall("hub.readTrustContent", () => readTrustContent(tx, workspaceId));

/**
 * Brings a workspace's claims to its current control states and frameworks, records
 * `trust_center.claim_lost` for each lost claim the live site shows, and sets or clears the
 * site's `stale_at`. Returns the ids of the lost claims.
 */
export const syncTrustClaims = Effect.fn("TrustWriter.sync")(function* (
  tx: DbTx,
  scope: WriteScope,
) {
  const { workspaceId, now } = scope;

  yield* advisoryLock(tx, trustLockKey(workspaceId));

  const stored = yield* lockTrustClaims(tx, workspaceId);
  const plan = planClaims(yield* readClaimTargets(tx, workspaceId), stored);

  yield* insertTrustClaims(
    tx,
    workspaceId,
    plan.inserts.map((insert) => ({ id: createId(ID_PREFIXES.trust_claim), ...insert })),
    now,
  );
  yield* updateTrustClaims(tx, plan.updates, now);
  yield* deleteTrustClaims(tx, plan.deletes);

  const lost: readonly string[] = plan.lost.map((claim) => claim.id);
  const site = yield* lockTrustCenter(tx, workspaceId);

  if (!site || site.status !== "published") return lost;

  const live = Option.getOrNull(decodeTrustContent(site.content));

  if (live) {
    for (const claim of plan.lost) {
      if (!shows(live, claim.frameworkId, claim.controlId)) continue;

      yield* emitEvent(scope, {
        type: "trust_center.claim_lost",
        subjectId: claim.id,
        payload: { frameworkId: claim.frameworkId },
        dedupeKey: DEDUPE_KEYS.claimLost(claim.id, now),
      });
    }
  }

  const current = live !== null && sameTrustContent(live, yield* currentContent(tx, workspaceId));

  yield* setTrustCenterStale(tx, workspaceId, current ? null : (site.staleAt ?? now));

  return lost;
});

/**
 * Publishes a workspace's trust center for `TrustCenter.publish`, in its transaction: brings the
 * claims to current control states first, so the site never shows a claim its sync has not
 * caught up with, has `store` write the content as the live site, and clears `stale_at`, since
 * the site now shows what publishing would. Returns the content `store` wrote.
 */
export const publishTrustContent = Effect.fn("TrustWriter.publish")(function* <E>(
  tx: DbTx,
  scope: WriteScope,
  store: (content: TrustCenterContent) => Effect.Effect<void, E>,
) {
  yield* syncTrustClaims(tx, scope);

  const content = yield* currentContent(tx, scope.workspaceId);

  yield* store(content);
  yield* setTrustCenterStale(tx, scope.workspaceId, null);

  return content;
});
