import { Effect } from "effect";
import { storeCall } from "../../../../platform/failures.ts";
import type { DbTx } from "../../../../platform/txid.ts";
import { json } from "./values.ts";

/** Score days (`ScoreWriter`) and policy drifts (the `policy-drift` listener). */

/** One framework's score for one UTC day; a second write that day replaces it. */
export const upsertScoreDay = (
  tx: DbTx,
  row: {
    readonly workspaceId: string;
    readonly frameworkId: string;
    readonly day: string;
    readonly percent: number | null;
    readonly met: number;
    readonly scored: number;
  },
) => {
  const record = json({
    workspace_id: row.workspaceId,
    framework_id: row.frameworkId,
    day: row.day,
    percent: row.percent,
    met: row.met,
    scored: row.scored,
  });

  return storeCall("hub.upsertScoreDay", () =>
    tx.execute(
      tx.raw.sql`INSERT INTO framework_score_day (workspace_id, framework_id, day, percent, met,
          scored)
        SELECT r.workspace_id, r.framework_id, r.day, r.percent, r.met, r.scored
          FROM jsonb_to_record(${record}::jsonb) AS r(workspace_id text, framework_id text,
               day date, percent int2, met int, scored int)
        ON CONFLICT (framework_id, day) DO UPDATE SET percent = EXCLUDED.percent,
          met = EXCLUDED.met, scored = EXCLUDED.scored`
        .affectedCount()
        .build(),
    ),
  ).pipe(Effect.asVoid);
};

/**
 * A policy fact's drift after its event (spec 9.4): a detection opens it with the tools in use
 * and its count, a resolution closes it. Only `detectDrift` calls it, under the workspace's
 * drift lock.
 */
export const writePolicyDrift = (
  tx: DbTx,
  workspaceId: string,
  drift: {
    readonly policyId: string;
    readonly fact: string;
    readonly open: boolean;
    readonly observedHash: string;
    readonly detections: number;
  },
  at: Date,
) =>
  storeCall("hub.writePolicyDrift", async () => {
    if (!drift.open) {
      await tx.orm.public.PolicyDrift.where({ policyId: drift.policyId, fact: drift.fact }).update({
        status: "resolved",
        resolvedAt: at,
      });

      return;
    }

    const detected = {
      status: "open",
      observedHash: drift.observedHash,
      detections: drift.detections,
      detectedAt: at,
      resolvedAt: null,
    };

    await tx.orm.public.PolicyDrift.upsert({
      create: { workspaceId, policyId: drift.policyId, fact: drift.fact, ...detected },
      update: detected,
    });
  });
