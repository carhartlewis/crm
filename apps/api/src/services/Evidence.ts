import { memberProofValidUntil } from "@comp/compliance/state";
import { EVIDENCE_FREQUENCIES, isOneOf, PROOF_SUMMARY_MAX } from "@comp/core/compliance";
import { ID_PREFIXES } from "@comp/core/ids";
import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "./compliance/ComplianceKit.ts";
import {
  type ComplianceDeps,
  type ComplianceError,
  complianceRead,
  complianceWrite,
  forbidden,
  invalid,
  isManager,
  notFound,
  type Origin,
  parseTime,
  requiredText,
  requireId,
  requireManager,
  requireMember,
  txidOf,
} from "./compliance/context.ts";
import { decodeComplianceFile, fileKey, type StoredFile } from "./compliance/files.ts";
import { lockForEvidence, recomputeControls } from "./hub/writers/control-state.ts";
import type { Actor } from "./record-writes.ts";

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

/** Proofs whose origin a member, the agent or a workflow made; the hub owns signal proofs. */
const MEMBER_ORIGINS = new Set(["member", "agent", "workflow"]);

export function makeEvidence(deps: ComplianceDeps): EvidenceService {
  const write = complianceWrite(deps);
  const read = complianceRead(deps);

  return {
    addProof: (actor, evidenceId, input, origin = "member") => {
      const file = input.file ? decodeComplianceFile(input.file) : null;

      return write(actor, "add proof", async ({ tx, caller, now, event }) => {
        const { workspaceId } = caller;
        const id = requireId(ID_PREFIXES.evidence_proof, input.id, "proof");

        if (file && !file.ok) throw invalid(file.message);

        if (file && input.capture_id) throw invalid("Attach a file or a capture, not both.");

        const known = await tx.orm.public.EvidenceProof.where({ id }).first();

        if (known) {
          if (known.workspaceId !== workspaceId || known.evidenceId !== evidenceId) {
            throw invalid("That proof id is taken.");
          }

          return;
        }

        const evidence = await tx.orm.public.Evidence.where({
          workspaceId,
          id: evidenceId,
        }).first();

        if (!evidence) throw notFound("evidence item");

        if (evidence.notApplicableReason !== null) {
          throw invalid("This evidence is marked not applicable.");
        }

        if (!isOneOf(EVIDENCE_FREQUENCIES, evidence.frequency)) {
          throw invalid("This evidence item has no known frequency.");
        }

        const capture = input.capture_id
          ? await tx.orm.public.EvidenceCapture.where({
              workspaceId,
              id: requireId(ID_PREFIXES.evidence_capture, input.capture_id, "capture"),
            }).first()
          : null;

        if (input.capture_id && !capture) throw notFound("capture");

        if (capture?.evidenceId && capture.evidenceId !== evidenceId) {
          throw invalid("This capture was made for another evidence item.");
        }

        const summary = requiredText(input.summary, "The summary", PROOF_SUMMARY_MAX);

        // A capture was collected when the browser took it; a capturer whose clock runs ahead
        // counts from when the API received it.
        const captured = capture
          ? capture.capturedAt > now
            ? capture.receivedAt
            : capture.capturedAt
          : null;

        const collectedAt = parseTime(input.collected_at, "The collection time") ?? captured ?? now;

        if (collectedAt > now) throw invalid("Proof cannot be collected in the future.");

        const key = capture
          ? capture.stampedKey
          : file?.ok
            ? fileKey(workspaceId, "evidence", id)
            : null;

        if (key && file?.ok && !capture) await deps.files.put(key, file.file);

        await tx.orm.public.EvidenceProof.create({
          id,
          workspaceId,
          evidenceId,
          originKind: origin,
          originKey: `${origin}:${id}`,
          summary,
          fileKey: key,
          captureId: capture?.id ?? null,
          collectedAt,
          validUntil: memberProofValidUntil(collectedAt, evidence.frequency),
          createdById: caller.userId,
        });

        await event({
          type: "evidence_proof.added",
          subjectId: id,
          payload: { evidenceId, originKind: origin },
        });
      }).pipe(Effect.map(txidOf));
    },

    updateEvidence: (actor, id, input) =>
      write(actor, "update evidence", async ({ tx, caller, now, event }) => {
        const { workspaceId } = caller;

        // The recompute below locks controls and then this item: take both first, in that order.
        await lockForEvidence(tx, workspaceId, [id]);

        const evidence = await tx.orm.public.Evidence.where({ workspaceId, id }).first();

        if (!evidence) throw notFound("evidence item");

        if (input.paused !== undefined || input.not_applicable_reason !== undefined) {
          requireManager(caller, "pause evidence or mark it not applicable");
        }

        const paused =
          input.paused === undefined
            ? evidence.automationPausedAt
            : input.paused
              ? (evidence.automationPausedAt ?? now)
              : null;

        const reason =
          input.not_applicable_reason === undefined
            ? evidence.notApplicableReason
            : input.not_applicable_reason === null
              ? null
              : requiredText(input.not_applicable_reason, "The reason", 2000);

        const owner =
          input.owner_user_id === undefined
            ? evidence.ownerUserId
            : await requireMember(tx, workspaceId, input.owner_user_id);

        await tx.orm.public.Evidence.where({ id }).update({
          automationPausedAt: paused,
          notApplicableReason: reason,
          ownerUserId: owner,
          updatedAt: now,
        });

        // Whether an item applies changes its controls' evidence status: recompute them here,
        // as a library call of `ControlStateWriter` in this transaction (spec 5.6).
        if (reason !== evidence.notApplicableReason) {
          await recomputeControls(
            tx,
            { workspaceId, now, emit: event },
            { controlIds: [], evidenceIds: [id] },
          );
        }
      }).pipe(Effect.map(txidOf)),

    revokeProof: (actor, id, reason) =>
      write(actor, "revoke proof", async ({ tx, caller, now, event }) => {
        const proof = await tx.orm.public.EvidenceProof.where({
          workspaceId: caller.workspaceId,
          id,
        }).first();

        if (!proof) throw notFound("proof");

        if (!MEMBER_ORIGINS.has(proof.originKind)) {
          throw forbidden("The hub manages this proof: it goes when its check stops passing.");
        }

        if (proof.createdById !== caller.userId && !isManager(caller.role)) {
          throw forbidden("Only the member who added this proof, owners and admins can revoke it.");
        }

        if (proof.revokedAt !== null) return;

        await tx.orm.public.EvidenceProof.where({ id }).update({
          revokedAt: now,
          revokedReason: requiredText(reason, "The reason", 300),
        });

        await event({
          type: "evidence_proof.revoked",
          subjectId: id,
          payload: {
            evidenceId: proof.evidenceId,
            originKind:
              proof.originKind === "agent" || proof.originKind === "workflow"
                ? proof.originKind
                : "member",
          },
        });
      }).pipe(Effect.map(txidOf)),

    proofFile: (actor, id) =>
      read(actor, "read proof file", async ({ tx, caller }) => {
        const proof = await tx.orm.public.EvidenceProof.where({
          workspaceId: caller.workspaceId,
          id,
        }).first();

        if (!proof?.fileKey) throw notFound("proof file");

        const file = await deps.files.read(proof.fileKey);

        if (!file) throw notFound("proof file");

        return file;
      }),
  };
}

export class Evidence extends Context.Service<Evidence, EvidenceService>()(
  "@comp/api/services/Evidence",
) {
  static readonly layer = Layer.effect(
    Evidence,
    Effect.gen(function* () {
      return makeEvidence(yield* ComplianceKit);
    }),
  ).pipe(Layer.provide(ComplianceKit.layer));
}
