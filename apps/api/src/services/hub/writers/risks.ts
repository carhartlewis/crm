import { isOneOf, RISK_SOURCE_KINDS, type RiskSourceKind } from "@comp/core/compliance";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { DbTx } from "../../txid.ts";
import { insertHubRisk, linkHubRiskControls, lockHubRisk, reopenHubRisk } from "./columns.ts";
import type { WriteScope } from "./scope.ts";

/**
 * `RiskWriter` (spec 8.4, 9.3): the only writer of hub risks (`source_kind <> 'member'`) and of
 * `risk_control` rows with `source = 'hub'`. One risk per source; a closed one opens again when
 * its source fails again. Members still own the treatment, the owner and the review date.
 */

export interface HubRiskInput {
  readonly sourceKind: Exclude<RiskSourceKind, "member">;
  readonly sourceId: string;
  readonly title: string;
  readonly description: string | null;
  readonly scfRiskId: string | null;
  readonly category: string | null;
  readonly ownerUserId: string | null;
  readonly controlIds: readonly string[];
}

export const isHubRiskSource = (kind: string): kind is Exclude<RiskSourceKind, "member"> =>
  kind !== "member" && isOneOf(RISK_SOURCE_KINDS, kind);

/** The risk of a hub source, made or opened again, linked to its controls. */
export async function ensureRiskForSource(
  tx: DbTx,
  scope: WriteScope,
  input: HubRiskInput,
): Promise<{ readonly riskId: string; readonly created: boolean }> {
  const { workspaceId } = scope;

  const inserted = await insertHubRisk(tx, {
    id: createId(ID_PREFIXES.risk),
    workspaceId,
    sourceKind: input.sourceKind,
    sourceId: input.sourceId,
    title: input.title,
    description: input.description,
    scfRiskId: input.scfRiskId,
    category: input.category,
    ownerUserId: input.ownerUserId,
  });

  const risk = inserted
    ? { id: inserted }
    : await lockHubRisk(tx, workspaceId, input.sourceKind, input.sourceId);

  if (!risk) throw new Error(`The hub risk of ${input.sourceKind} ${input.sourceId} is missing.`);

  const reopened =
    inserted || input.sourceKind === "framework" ? false : await reopenHubRisk(tx, risk.id);

  const linked = await linkHubRiskControls(tx, workspaceId, risk.id, input.controlIds);

  if (inserted) {
    await scope.emit({
      type: "risk.created",
      subjectId: risk.id,
      payload: { sourceKind: input.sourceKind },
    });
  } else if (reopened || linked > 0) {
    await scope.emit({
      type: "risk.updated",
      subjectId: risk.id,
      payload: { sourceKind: input.sourceKind },
    });
  }

  return { riskId: risk.id, created: inserted !== null };
}
