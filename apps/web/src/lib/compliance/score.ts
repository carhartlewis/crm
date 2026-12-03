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

export interface ScoredLink {
  readonly requirement_id: string;
  readonly control_id: string;
  readonly relationship: string;
  readonly strength: number;
}

export interface ScoredRequirement {
  readonly id: string;
  readonly framework_id: string;
  readonly mapped: boolean;
  readonly scored: boolean;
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

/** A requirement's links as the shared rules read them, each with its control's credit. */
function linkInputs(
  links: readonly ScoredLink[],
  controlsById: ReadonlyMap<string, ScoredControl>,
): shared.LinkInput[] {
  return links.flatMap((link) => {
    const control = controlsById.get(link.control_id);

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
  /** Requirements with no SCF control ("No SCF control"). */
  readonly unmapped: number;
}

/** Indexes links by requirement, once per render of a page that scores several frameworks. */
export function linksByRequirement<L extends ScoredLink>(links: readonly L[]) {
  const map = new Map<string, L[]>();

  for (const link of links) {
    const list = map.get(link.requirement_id);

    if (list) list.push(link);
    else map.set(link.requirement_id, [link]);
  }

  return map;
}

/** A framework's score over its scored requirements (7.3). */
export function frameworkScore(
  requirements: readonly ScoredRequirement[],
  links: ReadonlyMap<string, readonly ScoredLink[]>,
  controlsById: ReadonlyMap<string, ScoredControl>,
): FrameworkScore {
  const score = shared.frameworkScore(
    requirements.map((requirement) => ({
      scored: requirement.scored,
      mapped: requirement.mapped,
      links: linkInputs(links.get(requirement.id) ?? [], controlsById),
    })),
  );

  return {
    percent: score.percent,
    met: score.met,
    scored: score.scored,
    unmapped: requirements.filter((requirement) => !requirement.mapped).length,
  };
}
