import { scoreFramework } from "@comp/compliance/score";
import {
  type ControlEvidenceStatus,
  type ControlStatus,
  type Relationship,
  CONTROL_EVIDENCE_STATUSES,
  CONTROL_STATUSES,
  isOneOf,
  RELATIONSHIPS,
} from "@comp/core/compliance";
import { Effect } from "effect";
import { storeCall } from "../../../platform/failures.ts";
import type { DbTx } from "../../../platform/txid.ts";
import { upsertScoreDay } from "./columns/score-columns-pg.ts";
import { unique } from "./scope.ts";
import type { WriteScope } from "./emit-pg.ts";

/**
 * `ScoreWriter` (spec 7.5): one `framework_score_day` row per active framework and UTC day, from
 * the same `scoreFramework` the browser runs on synced rows. A second write that day replaces it.
 */

/** A framework's score from rows read in a transaction; removed rows do not count (ADR 0067). */
export const frameworkScoreIn = (tx: DbTx, workspaceId: string, frameworkId: string) =>
  storeCall("hub.frameworkScore", async () => {
    const requirements = await tx.orm.public.Requirement.where({ workspaceId, frameworkId })
      .where((row) => row.removedAt.isNull())
      .select("id", "scored", "mapped")
      .all();

    const requirementIds = requirements.map((requirement) => requirement.id);

    const links =
      requirementIds.length === 0
        ? []
        : await tx.orm.public.RequirementControl.where({ workspaceId })
            .where((row) => row.requirementId.in(requirementIds))
            .where((row) => row.removedAt.isNull())
            .select("requirementId", "controlId", "relationship", "strength")
            .all();

    const controlIds = unique(links.map((link) => link.controlId));

    const controls =
      controlIds.length === 0
        ? []
        : await tx.orm.public.Control.where({ workspaceId })
            .where((row) => row.id.in(controlIds))
            .select("id", "status", "evidenceStatus", "blockingSignals", "weight")
            .all();

    return scoreFramework({
      requirements,
      links: links.flatMap((link) =>
        isOneOf(RELATIONSHIPS, link.relationship)
          ? [{ ...link, relationship: link.relationship satisfies Relationship }]
          : [],
      ),
      controls: controls.map((control) => ({
        id: control.id,
        weight: control.weight,
        blockingSignals: control.blockingSignals,
        status: (isOneOf(CONTROL_STATUSES, control.status)
          ? control.status
          : "not_started") satisfies ControlStatus,
        evidenceStatus: (isOneOf(CONTROL_EVIDENCE_STATUSES, control.evidenceStatus)
          ? control.evidenceStatus
          : "none") satisfies ControlEvidenceStatus,
      })),
    });
  });

/** Writes the day's row for the workspace's active frameworks, or only `frameworkIds`. */
export const writeScoreDay = Effect.fn("ScoreWriter.writeDay")(function* (
  tx: DbTx,
  scope: WriteScope,
  day: string,
  frameworkIds?: readonly string[],
) {
  const frameworks = yield* storeCall("hub.activeFrameworks", () =>
    tx.orm.public.Framework.where({ workspaceId: scope.workspaceId, status: "active" })
      .select("id")
      .all(),
  );

  const chosen = frameworks.filter(
    (framework) => frameworkIds === undefined || frameworkIds.includes(framework.id),
  );

  for (const framework of chosen) {
    const score = yield* frameworkScoreIn(tx, scope.workspaceId, framework.id);

    yield* upsertScoreDay(tx, {
      workspaceId: scope.workspaceId,
      frameworkId: framework.id,
      day,
      percent: score.percent,
      met: score.met,
      scored: score.scored,
    });
  }

  return chosen.length;
});
