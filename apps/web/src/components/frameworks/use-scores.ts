import {
  type FrameworkScore,
  frameworkScore,
  linksByRequirement,
} from "../../lib/compliance/score.ts";
import type { Framework } from "../../lib/compliance/rows.ts";
import {
  byId,
  useControls,
  useFrameworks,
  useRequirementControls,
  useRequirements,
} from "../compliance/use-compliance.ts";

export interface ScoredFramework {
  readonly framework: Framework;
  readonly score: FrameworkScore;
}

/**
 * The workspace's active frameworks in their order, each with its live score from the synced
 * requirements, links and controls (spec 7.5). Computed in render: nothing stores it.
 */
export function useFrameworkScores(workspaceId: string) {
  const frameworks = useFrameworks(workspaceId);
  const requirements = useRequirements(workspaceId);
  const links = useRequirementControls(workspaceId);
  const controls = useControls(workspaceId);

  const controlsById = byId(controls.rows);
  const byRequirement = linksByRequirement(links.rows);

  const active = frameworks.rows
    .filter((framework) => framework.status === "active")
    .toSorted((left, right) => left.sort - right.sort || left.name.localeCompare(right.name));

  const scored: readonly ScoredFramework[] = active.map((framework) => ({
    framework,
    score: frameworkScore(
      requirements.rows.filter((requirement) => requirement.framework_id === framework.id),
      byRequirement,
      controlsById,
    ),
  }));

  return {
    scored,
    all: frameworks.rows,
    loading: frameworks.loading || requirements.loading || links.loading || controls.loading,
  };
}
