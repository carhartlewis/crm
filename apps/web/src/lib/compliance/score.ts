import * as shared from "@comp/compliance/score";
import {
  CONTROL_EVIDENCE_STATUSES,
  CONTROL_STATUSES,
  isOneOf,
  RELATIONSHIPS,
} from "@comp/core/compliance";

/**
 * Framework scores on synced rows (spec 7.1 to 7.3), computed in render: nothing stores the
 * live score. The rules are `@comp/compliance/score`, the same functions the API and
 * `ScoreWriter` call; this module reads the synced snake_case rows into them.
 */

/** The control columns a score reads. */
export interface ScoredControl {
  readonly id: string;
  readonly status: string;
  readonly evidence_status: string;
  readonly blocking_signals: number;
  readonly weight: number;
}

/** A requirement link; a removed one (`removed_at` set, ADR 0067) leaves every score. */
export interface ScoredLink {
  readonly requirement_id: string;
  readonly control_id: string;
  readonly relationship: string;
  readonly strength: number;
  readonly removed_at: string | null;
}

/** A requirement; a removed one leaves the framework's score and its unmapped count. */
export interface ScoredRequirement {
  readonly id: string;
  readonly framework_id: string;
  readonly mapped: boolean;
  readonly scored: boolean;
  readonly removed_at: string | null;
}

export type RequirementScore = shared.RequirementScore;

/**
 * A control's credit (7.1), or null when it is not applicable and leaves every sum. A status the
 * app doesn't know yet earns nothing, as `not_started` does.
 */
export function controlCredit(control: ScoredControl): number | null {
  const status = isOneOf(CONTROL_STATUSES, control.status) ? control.status : "not_started";

  const evidenceStatus = isOneOf(CONTROL_EVIDENCE_STATUSES, control.evidence_status)
    ? control.evidence_status
    : "none";

  return shared.controlCredit({
    status,
    evidenceStatus,
    blockingSignals: control.blocking_signals,
  });
}

/**
 * A requirement's live links as the shared rules read them, each with its control's credit. A
 * removed link counts for nothing, as the API's score skips it.
 */
function linkInputs(
  links: readonly ScoredLink[],
  controlsById: ReadonlyMap<string, ScoredControl>,
): shared.LinkInput[] {
  return links.flatMap((link) => {
    const control = link.removed_at === null ? controlsById.get(link.control_id) : undefined;

    if (!control) return [];

    return [
      {
        relationship: isOneOf(RELATIONSHIPS, link.relationship)
          ? link.relationship
          : "intersects_with",
        strength: link.strength,
        weight: control.weight,
        credit: controlCredit(control),
      },
    ];
  });
}

/** A requirement's score from its links (7.2). */
export function requirementScore(
  links: readonly ScoredLink[],
  controlsById: ReadonlyMap<string, ScoredControl>,
): RequirementScore {
  return shared.requirementScore(linkInputs(links, controlsById));
}

export interface FrameworkScore {
  /** 0 to 100, at most 99 while any scored requirement is not met; null with nothing scored. */
  readonly percent: number | null;
  readonly met: number;
  readonly scored: number;
  /** Live requirements with no live link to a control ("No control"). */
  readonly unmapped: number;
}

/**
 * Indexes the live links by requirement, once per render of a page that scores several
 * frameworks. Removed links are left out.
 */
export function linksByRequirement<L extends ScoredLink>(links: readonly L[]) {
  const map = new Map<string, L[]>();

  for (const link of links) {
    if (link.removed_at !== null) continue;

    const list = map.get(link.requirement_id);

    if (list) list.push(link);
    else map.set(link.requirement_id, [link]);
  }

  return map;
}

/** A framework's score over its live scored requirements (7.3); removed ones leave it. */
export function frameworkScore(
  requirements: readonly ScoredRequirement[],
  links: ReadonlyMap<string, readonly ScoredLink[]>,
  controlsById: ReadonlyMap<string, ScoredControl>,
): FrameworkScore {
  const live = requirements.filter((requirement) => requirement.removed_at === null);

  const score = shared.frameworkScore(
    live.map((requirement) => ({
      scored: requirement.scored,
      mapped: requirement.mapped,
      links: linkInputs(links.get(requirement.id) ?? [], controlsById),
    })),
  );

  return {
    percent: score.percent,
    met: score.met,
    scored: score.scored,
    unmapped: live.filter((requirement) => !requirement.mapped).length,
  };
}
