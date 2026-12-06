import type { TrustClaimReason } from "@comp/core/compliance";

/**
 * `TrustWriter`'s rule and plan (spec 5.6, 9.7): one claim per framework and control that the
 * framework's requirements link (`requirement_control`), eligible when the control's state is
 * `passing` and the framework is active: comp-neo's `eligibility.ts` on our state column. An
 * archived framework keeps its claims as `framework_archived`, so a site that shows them learns
 * they are lost.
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
