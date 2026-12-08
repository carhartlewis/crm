import type { TrustCenterContent, TrustCenterState } from "@comp/core/api";
import type { Control, Framework, TrustClaim } from "./rows.ts";

/**
 * Settings → Trust center (spec 9.7): each claim against what the published site shows, the
 * subprocessors and policies a publish would change, and the site's state. Pure, so tested.
 */

/**
 * A claim as the site sees it: `shown` (published and still eligible), `lost` (published but no
 * longer eligible: the hub emits `trust_center.claim_lost`), `eligible` (eligible, not on the
 * site until the next publish) or `ineligible`.
 */
export type ClaimState = "shown" | "lost" | "eligible" | "ineligible";

const CLAIM_ORDER = { lost: 0, shown: 1, eligible: 2, ineligible: 3 } as const;

export interface ClaimRow {
  readonly claim: TrustClaim;
  readonly control: Control | undefined;
  readonly state: ClaimState;
}

export interface FrameworkClaims {
  readonly framework: Framework;
  readonly rows: readonly ClaimRow[];
  readonly eligible: number;
  readonly shown: number;
  readonly lost: number;
}

const liveKey = (frameworkId: string, controlId: string) => `${frameworkId}:${controlId}`;

/** The controls the live site shows, by framework and control. */
export function liveClaims(live: TrustCenterContent | null): ReadonlySet<string> {
  return new Set(
    (live?.frameworks ?? []).flatMap((framework) =>
      framework.controls.map((control) => liveKey(framework.framework_id, control.control_id)),
    ),
  );
}

export function claimState(
  claim: Pick<TrustClaim, "framework_id" | "control_id" | "eligible">,
  live: ReadonlySet<string>,
): ClaimState {
  const shown = live.has(liveKey(claim.framework_id, claim.control_id));

  if (shown) return claim.eligible ? "shown" : "lost";

  return claim.eligible ? "eligible" : "ineligible";
}

/**
 * The claims per framework: every active framework, and an archived one while the site still
 * shows it (its claims are lost). Lost claims first, then shown, eligible and the rest, each by
 * control code.
 */
export function frameworkClaims(rows: {
  readonly frameworks: readonly Framework[];
  readonly controls: readonly Control[];
  readonly claims: readonly TrustClaim[];
  readonly live: TrustCenterContent | null;
}): readonly FrameworkClaims[] {
  const live = liveClaims(rows.live);
  const onSite = new Set((rows.live?.frameworks ?? []).map((framework) => framework.framework_id));
  const controls = new Map(rows.controls.map((control) => [control.id, control]));

  return rows.frameworks
    .filter((framework) => framework.status === "active" || onSite.has(framework.id))
    .toSorted((left, right) => left.sort - right.sort || left.name.localeCompare(right.name))
    .map((framework) => {
      const claimRows = rows.claims
        .filter((claim) => claim.framework_id === framework.id)
        .map((claim) => ({
          claim,
          control: controls.get(claim.control_id),
          state: claimState(claim, live),
        }))
        .toSorted(
          (left, right) =>
            CLAIM_ORDER[left.state] - CLAIM_ORDER[right.state] ||
            (left.control?.scf_id ?? "").localeCompare(right.control?.scf_id ?? ""),
        );

      return {
        framework,
        rows: claimRows,
        eligible: claimRows.filter((row) => row.claim.eligible).length,
        shown: claimRows.filter((row) => row.state === "shown").length,
        lost: claimRows.filter((row) => row.state === "lost").length,
      };
    });
}

/** What a publish would add to and take off a list the site shows. */
export interface ListChanges<T> {
  readonly added: readonly T[];
  readonly removed: readonly T[];
}

/** What a publish would add to and take off a list the site shows, by id. */
export function listChanges<T>(
  live: readonly T[],
  next: readonly T[],
  id: (item: T) => string,
): ListChanges<T> {
  const liveIds = new Set(live.map(id));
  const nextIds = new Set(next.map(id));

  return {
    added: next.filter((item) => !liveIds.has(id(item))),
    removed: live.filter((item) => !nextIds.has(id(item))),
  };
}

/** The site's state in one line, and whether Publish has something to do. */
export interface SiteSummary {
  readonly label: string;
  readonly stale: boolean;
}

/**
 * The site's state. `stale_at` comes with the trust center's state, which is read, not synced;
 * the claims are synced, so a claim that turns lost, or a new eligible one, marks the site
 * changed at once, before that read catches up with the hub.
 */
export function siteSummary(
  state: TrustCenterState,
  claims: readonly { readonly rows: readonly Pick<ClaimRow, "state">[] }[],
): SiteSummary {
  if (state.status === "never_published") return { label: "Not published", stale: true };

  if (state.status === "withdrawn") return { label: "Withdrawn", stale: true };

  const stale =
    state.stale_at !== null ||
    claims.some((entry) =>
      entry.rows.some((row) => row.state === "lost" || row.state === "eligible"),
    );

  return {
    label: stale
      ? `Published revision ${state.revision} · changed since`
      : `Published revision ${state.revision} · up to date`,
    stale,
  };
}
