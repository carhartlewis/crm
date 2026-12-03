import type { Listener } from "../listener.ts";
import { step, unique } from "./run.ts";

/**
 * `evidence` (spec 8.4): a changed signal proves the items it names, or revokes its proofs.
 * Its reconcile brings every signal's proofs in line (spec 8.8).
 */
export const evidence: Listener = {
  id: "evidence",
  version: 1,
  events: ["control_signal.changed"],
  emits: ["evidence_proof.added", "evidence_proof.revoked"],
  daily: true,
  apply: (events, _prepared, ctx) =>
    step("evidence", async () => {
      for (const signalId of unique(events.map((event) => event.subjectId))) {
        // oxlint-disable-next-line no-await-in-loop -- one signal after another.
        await ctx.writers.evidence.sync(ctx, signalId);
      }
    }),
  reconcile: (workspaceId, ctx) =>
    step("evidence", async () => {
      const rows = await ctx.tx.orm.public.ControlSignal.where({ workspaceId })
        .select("id")
        .orderBy((row) => row.id.asc())
        .all();

      for (const row of rows) {
        // oxlint-disable-next-line no-await-in-loop -- one signal after another.
        await ctx.writers.evidence.sync(ctx, row.id);
      }
    }),
};
