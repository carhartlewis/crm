import { Context, Effect, Layer } from "effect";
import { type ComplianceError, type Origin, txidOf } from "../compliance/context.ts";
import type { StoredFile } from "../compliance/files.ts";
import type { Actor } from "../records/record-writes.ts";
import { dieOnStoreError } from "../../platform/failures.ts";
import { EvidenceStore } from "./evidence-store.ts";

/**
 * Evidence items and their proofs (spec 7.0, 11, 12). Proofs are added or revoked, never edited.
 * A member proof lasts one frequency period from its collection. Files go to private storage
 * under `workspaces/<workspaceId>/evidence/<proofId>` and are served after a membership check.
 */

export interface AddProofInput {
  readonly id: string;
  readonly summary: string;
  readonly collected_at?: string | undefined;
  readonly file?: { readonly filename: string; readonly data: string } | undefined;
  /** A browser capture (ADR 0058): its stamped PDF becomes the proof's file, with no copy. */
  readonly capture_id?: string | undefined;
}

export interface UpdateEvidenceInput {
  readonly paused?: boolean | undefined;
  readonly not_applicable_reason?: string | null | undefined;
  readonly owner_user_id?: string | null | undefined;
}

type Written = Effect.Effect<{ readonly txid: number }, ComplianceError>;

export interface EvidenceService {
  readonly addProof: (
    actor: Actor,
    evidenceId: string,
    input: AddProofInput,
    origin?: Origin,
  ) => Written;
  readonly updateEvidence: (actor: Actor, id: string, input: UpdateEvidenceInput) => Written;
  readonly revokeProof: (actor: Actor, id: string, reason: string) => Written;
  readonly proofFile: (actor: Actor, id: string) => Effect.Effect<StoredFile, ComplianceError>;
}

export class Evidence extends Context.Service<Evidence, EvidenceService>()(
  "@comp/api/evidence/Evidence",
) {
  /** Needs `EvidenceStore`. */
  static readonly layer = Layer.effect(
    Evidence,
    Effect.gen(function* () {
      const store = yield* EvidenceStore;

      const addProof = Effect.fn("Evidence.addProof")(function* (
        actor: Actor,
        evidenceId: string,
        input: AddProofInput,
        origin: Origin = "member",
      ) {
        return txidOf(yield* store.addProof(actor, evidenceId, input, origin));
      }, dieOnStoreError);

      const updateEvidence = Effect.fn("Evidence.updateEvidence")(function* (
        actor: Actor,
        id: string,
        input: UpdateEvidenceInput,
      ) {
        return txidOf(yield* store.updateEvidence(actor, id, input));
      }, dieOnStoreError);

      const revokeProof = Effect.fn("Evidence.revokeProof")(function* (
        actor: Actor,
        id: string,
        reason: string,
      ) {
        return txidOf(yield* store.revokeProof(actor, id, reason));
      }, dieOnStoreError);

      const proofFile = Effect.fn("Evidence.proofFile")(function* (actor: Actor, id: string) {
        return yield* store.proofFile(actor, id);
      }, dieOnStoreError);

      return Evidence.of({ addProof, updateEvidence, revokeProof, proofFile });
    }),
  );
}
