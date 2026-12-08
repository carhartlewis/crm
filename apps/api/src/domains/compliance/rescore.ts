import {
  scoredRequirementIds,
  type ScoreUnit,
  type Soc2Profile,
} from "@comp/compliance/frameworks";

/**
 * The pure part of `rescoreFramework` (ADR 0067, spec 5 of custom frameworks): `mapped` and
 * `scored` for every requirement of a framework from its current rows.
 */

/** A requirement as the rescore reads it. */
export interface RescoreRequirement {
  readonly id: string;
  readonly code: string;
  /**
   * The code the catalog gave a catalog requirement, which a `criterion` framework (SOC 2) scores
   * by even after a member changes `code`; null for a custom requirement.
   */
  readonly catalogCode: string | null;
  readonly parentCode: string | null;
  readonly sort: number;
  /** Not removed. */
  readonly live: boolean;
  /** Has at least one live link to a control. */
  readonly linked: boolean;
}

export interface RescoredRequirement {
  readonly id: string;
  readonly mapped: boolean;
  readonly scored: boolean;
}

/**
 * `mapped` is true for a live requirement with a live link. `scored` comes from
 * `scoredRequirementIds` over the live requirements, each parent found from `parent_code` among
 * them: the first live requirement with that code, in sort order. A removed requirement is
 * neither mapped nor scored.
 *
 * A `criterion` framework reads a catalog requirement's profile and point of focus from its
 * catalog code, so changing the code never moves it in or out of the score. A custom requirement
 * there has no trust services category to read, so it counts whenever it is mapped.
 */
export function rescoredRequirements(
  scoreUnit: ScoreUnit,
  requirements: readonly RescoreRequirement[],
  profiles: readonly Soc2Profile[],
): RescoredRequirement[] {
  const live = requirements.filter((row) => row.live).toSorted((a, b) => a.sort - b.sort);

  const scored =
    scoreUnit === "criterion" ? scoredCriteria(live, profiles) : scoredLeaves(live, profiles);

  return requirements.map((row) => ({
    id: row.id,
    mapped: row.live && row.linked,
    scored: scored.has(row.id),
  }));
}

function scoredLeaves(live: readonly RescoreRequirement[], profiles: readonly Soc2Profile[]) {
  const idOfCode = new Map<string, string>();

  for (const row of live) if (!idOfCode.has(row.code)) idOfCode.set(row.code, row.id);

  return scoredRequirementIds(
    { scoreUnit: "leaf" },
    live.map((row) => {
      const parentId = row.parentCode === null ? null : (idOfCode.get(row.parentCode) ?? null);

      return {
        id: row.id,
        code: row.code,
        // A requirement never hangs under itself.
        parentId: parentId === row.id ? null : parentId,
        mapped: row.linked,
      };
    }),
    profiles,
  );
}

function scoredCriteria(live: readonly RescoreRequirement[], profiles: readonly Soc2Profile[]) {
  const scored = scoredRequirementIds(
    { scoreUnit: "criterion" },
    live.flatMap((row) =>
      row.catalogCode === null
        ? []
        : [{ id: row.id, code: row.catalogCode, parentId: null, mapped: row.linked }],
    ),
    profiles,
  );

  for (const row of live) if (row.catalogCode === null && row.linked) scored.add(row.id);

  return scored;
}
