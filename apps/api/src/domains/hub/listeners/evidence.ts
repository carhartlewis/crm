import { Effect } from "effect";
import type { Listener } from "../listener.ts";
import { workspaceSignals } from "./evidence-pg.ts";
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
    step(
      "evidence",
      Effect.gen(function* () {
        // One signal after another.
        for (const signalId of unique(events.map((event) => event.subjectId))) {
          yield* ctx.writers.evidence.sync(ctx, signalId);
        }
      }),
    ),
  reconcile: (workspaceId, ctx) =>
    step(
      "evidence",
      Effect.gen(function* () {
        for (const signalId of yield* workspaceSignals(ctx.tx, workspaceId)) {
          yield* ctx.writers.evidence.sync(ctx, signalId);
        }
      }),
    ),
};
