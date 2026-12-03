import {
  CONTROL_SIGNALS_SYNC_PATH,
  EVIDENCE_CONTROLS_SYNC_PATH,
  EVIDENCE_PROOFS_SYNC_PATH,
  EVIDENCE_SYNC_PATH,
} from "@comp/core/api";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { mutationOptions } from "@tanstack/react-query";
import { readOnly, readOnlyBy } from "../read-only-collection.ts";
import type { ControlSignal, Evidence, EvidenceControl, EvidenceProof } from "./rows.ts";
import { fileBody, writeAndAwait } from "./write.ts";

export const evidenceCollection = readOnly<Evidence>("evidence", EVIDENCE_SYNC_PATH);

export const evidenceControlsCollection = readOnlyBy<EvidenceControl>(
  "evidence-controls",
  EVIDENCE_CONTROLS_SYNC_PATH,
  (row) => `${row.evidence_id}:${row.control_id}`,
);

export const evidenceProofsCollection = readOnly<EvidenceProof>(
  "evidence-proofs",
  EVIDENCE_PROOFS_SYNC_PATH,
);

export const controlSignalsCollection = readOnly<ControlSignal>(
  "control-signals",
  CONTROL_SIGNALS_SYNC_PATH,
);

/** A proof the member adds: a file, or an attestation with none. */
export interface ProofInput {
  readonly summary: string;
  readonly file: File | null;
}

/**
 * Adds a member proof to an evidence item and waits for it to sync. The id is made here, so a
 * retry finds the same proof.
 */
export const addProofMutation = mutationOptions({
  mutationKey: ["evidence", "add-proof"],
  mutationFn: async (args: { workspaceId: string; evidenceId: string; input: ProofInput }) => {
    const proof = { id: createId(ID_PREFIXES.evidence_proof), summary: args.input.summary };

    // An attestation sends no file.
    const body = args.input.file ? { ...proof, file: await fileBody(args.input.file) } : proof;

    return writeAndAwait(
      evidenceProofsCollection(args.workspaceId),
      `/api/evidence/${encodeURIComponent(args.evidenceId)}/proofs`,
      "POST",
      body,
    );
  },
});

export const revokeProofMutation = mutationOptions({
  mutationKey: ["evidence", "revoke-proof"],
  mutationFn: (args: { workspaceId: string; proofId: string; reason: string }) =>
    writeAndAwait(
      evidenceProofsCollection(args.workspaceId),
      `/api/proofs/${encodeURIComponent(args.proofId)}/revoke`,
      "POST",
      { reason: args.reason },
    ),
});

/** Pauses or resumes an evidence item's automation (owners and admins). */
export const pauseEvidenceMutation = mutationOptions({
  mutationKey: ["evidence", "pause"],
  mutationFn: (args: { workspaceId: string; evidenceId: string; paused: boolean }) =>
    writeAndAwait(
      evidenceCollection(args.workspaceId),
      `/api/evidence/${encodeURIComponent(args.evidenceId)}`,
      "PATCH",
      { paused: args.paused },
    ),
});

/** The link a proof's file opens, streamed after a membership check. */
export const proofFileUrl = (proofId: string) => `/api/proofs/${encodeURIComponent(proofId)}/file`;
