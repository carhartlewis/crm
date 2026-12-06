import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "../compliance/compliance-kit.ts";
import type { Origin, StoreCall, WriteCall } from "../compliance/context.ts";
import type { StoredFile } from "../compliance/files.ts";
import type { Actor } from "../records/record-writes.ts";
import type { AddProofInput, UpdateEvidenceInput } from "./evidence.ts";
import { pgEvidenceStore } from "./evidence-store-pg.ts";

/** The port for evidence items and proofs: each call reads or writes in one transaction. */
export interface EvidenceStoreService {
  readonly addProof: (
    actor: Actor,
    evidenceId: string,
    input: AddProofInput,
    origin: Origin,
  ) => WriteCall<void>;
  readonly updateEvidence: (
    actor: Actor,
    id: string,
    input: UpdateEvidenceInput,
  ) => WriteCall<void>;
  readonly revokeProof: (actor: Actor, id: string, reason: string) => WriteCall<void>;
  /** The proof's stored file, read from private storage after the membership check. */
  readonly proofFile: (actor: Actor, id: string) => StoreCall<StoredFile>;
}

export class EvidenceStore extends Context.Service<EvidenceStore, EvidenceStoreService>()(
  "@comp/api/evidence/EvidenceStore",
) {
  /** The Postgres adapter, with files in private storage; needs `ComplianceKit`. */
  static readonly layer = Layer.effect(
    EvidenceStore,
    Effect.gen(function* () {
      return pgEvidenceStore(yield* ComplianceKit);
    }),
  );
}
