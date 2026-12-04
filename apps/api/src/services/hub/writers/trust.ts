import type { TrustCenterContent } from "@comp/core/api";
import { DEDUPE_KEYS } from "@comp/core/events";
import { Option } from "effect";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { TrustClaimReason } from "@comp/core/compliance";
import {
  decodeTrustContent,
  readTrustContent,
  sameTrustContent,
  shows,
} from "../../trust-center/content.ts";
import type { DbTx } from "../../txid.ts";
import {
  advisoryLock,
  deleteTrustClaims,
  insertTrustClaims,
  lockTrustCenter,
  lockTrustClaims,
  readClaimTargets,
  setTrustCenterStale,
  updateTrustClaims,
} from "./columns.ts";
import type { WriteScope } from "./scope.ts";

/**
 * `TrustWriter` (spec 5.6, 9.7): the only writer of `trust_claim`, and of the published site's
 * `stale_at`. It keeps one claim per framework and control that the framework's requirements link
 * (`requirement_control`), eligible when the control's state is `passing` and the framework is
 * active: comp-neo's `eligibility.ts` on our state column. An archived framework keeps its claims
 * as `framework_archived`, so a site that shows them learns they are lost.
 *
 * A claim the published site shows that stops being eligible records `trust_center.claim_lost`,
 * keyed by the claim's `updated_at` at the loss, so a rerun records nothing new. The site is
 * stale while publishing now would change it. `TrustCenter.publish` publishes through
 * `publishTrustContent`, a library call in its own transaction (spec 5.6).
 */

/** The lock a sync and a publish share: a publish sees claims before or after a sync, never half. */
export const trustLockKey = (workspaceId: string) => `${workspaceId}:trust-claims`;

/** Why a claim is or is not eligible (`TRUST_CLAIM_REASONS`); only `passing` is. */
export function claimReason(frameworkStatus: string, controlState: string): TrustClaimReason {
  if (frameworkStatus !== "active") return "framework_archived";

  switch (controlState) {
    case "passing":
      return "passing";
    case "failing":
      return "failing";
    case "not_applicable":
      return "not_applicable";
    // An accepted gap is not met: the site never claims it.
    default:
      return "incomplete";
  }
}

/** A framework and control the framework's requirements link. */
export interface ClaimTarget {
  readonly frameworkId: string;
  readonly frameworkStatus: string;
  readonly controlId: string;
  readonly controlState: string;
}

export interface StoredClaim {
  readonly id: string;
  readonly frameworkId: string;
  readonly controlId: string;
  readonly eligible: boolean;
  readonly reason: string;
}

export interface ClaimPlan {
  readonly inserts: readonly {
    readonly frameworkId: string;
    readonly controlId: string;
    readonly reason: TrustClaimReason;
  }[];
  readonly updates: readonly { readonly id: string; readonly reason: TrustClaimReason }[];
  readonly deletes: readonly string[];
  /** Claims that were eligible and are not now. */
  readonly lost: readonly StoredClaim[];
}

const pairKey = (frameworkId: string, controlId: string) => `${frameworkId}:${controlId}`;

/** The writes that bring the stored claims to the targets. A second plan over its result is empty. */
export function planClaims(
  targets: readonly ClaimTarget[],
  stored: readonly StoredClaim[],
): ClaimPlan {
  const storedByPair = new Map(
    stored.map((claim) => [pairKey(claim.frameworkId, claim.controlId), claim]),
  );

  const inserts: ClaimPlan["inserts"][number][] = [];
  const updates: ClaimPlan["updates"][number][] = [];
  const lost: StoredClaim[] = [];
  const seen = new Set<string>();

  for (const target of targets) {
    const key = pairKey(target.frameworkId, target.controlId);

    if (seen.has(key)) continue;

    seen.add(key);

    const reason = claimReason(target.frameworkStatus, target.controlState);
    const claim = storedByPair.get(key);

    if (!claim) {
      inserts.push({ frameworkId: target.frameworkId, controlId: target.controlId, reason });
      continue;
    }

    if (claim.reason === reason) continue;

    updates.push({ id: claim.id, reason });

    if (claim.eligible && reason !== "passing") lost.push(claim);
  }

  const deletes = stored.flatMap((claim) =>
    seen.has(pairKey(claim.frameworkId, claim.controlId)) ? [] : [claim.id],
  );

  return { inserts, updates, deletes, lost };
}

/**
 * Brings a workspace's claims to its current control states and frameworks, records
 * `trust_center.claim_lost` for each lost claim the live site shows, and sets or clears the
 * site's `stale_at`. Returns the ids of the lost claims.
 */
export async function syncTrustClaims(tx: DbTx, scope: WriteScope) {
  const { workspaceId, now } = scope;

  await advisoryLock(tx, trustLockKey(workspaceId));

  const stored = await lockTrustClaims(tx, workspaceId);
  const plan = planClaims(await readClaimTargets(tx, workspaceId), stored);

  await insertTrustClaims(
    tx,
    workspaceId,
    plan.inserts.map((insert) => ({ id: createId(ID_PREFIXES.trust_claim), ...insert })),
    now,
  );
  await updateTrustClaims(tx, plan.updates, now);
  await deleteTrustClaims(tx, plan.deletes);

  const site = await lockTrustCenter(tx, workspaceId);

  if (!site || site.status !== "published") return plan.lost.map((claim) => claim.id);

  const live = Option.getOrNull(decodeTrustContent(site.content));

  if (live) {
    for (const claim of plan.lost) {
      if (!shows(live, claim.frameworkId, claim.controlId)) continue;

      // oxlint-disable-next-line no-await-in-loop -- recorded in order.
      await scope.emit({
        type: "trust_center.claim_lost",
        subjectId: claim.id,
        payload: { frameworkId: claim.frameworkId },
        dedupeKey: DEDUPE_KEYS.claimLost(claim.id, now),
      });
    }
  }

  const current = live !== null && sameTrustContent(live, await readTrustContent(tx, workspaceId));

  await setTrustCenterStale(tx, workspaceId, current ? null : (site.staleAt ?? now));

  return plan.lost.map((claim) => claim.id);
}

/**
 * Publishes a workspace's trust center for `TrustCenter.publish`, in its transaction: brings the
 * claims to current control states first, so the site never shows a claim its sync has not
 * caught up with, has `store` write the content as the live site, and clears `stale_at`, since
 * the site now shows what publishing would. Returns the content `store` wrote.
 */
export async function publishTrustContent(
  tx: DbTx,
  scope: WriteScope,
  store: (content: TrustCenterContent) => Promise<void>,
) {
  await syncTrustClaims(tx, scope);

  const content = await readTrustContent(tx, scope.workspaceId);

  await store(content);
  await setTrustCenterStale(tx, scope.workspaceId, null);

  return content;
}
