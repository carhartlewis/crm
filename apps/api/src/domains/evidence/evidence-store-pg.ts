import { memberProofValidUntil } from "@comp/compliance/state";
import { EVIDENCE_FREQUENCIES, isOneOf, PROOF_SUMMARY_MAX } from "@comp/core/compliance";
import { ID_PREFIXES } from "@comp/core/ids";
import {
  forbidden,
  invalid,
  isManager,
  notFound,
  parseTime,
  requiredText,
  requireId,
  requireManager,
} from "../compliance/context.ts";
import {
  type ComplianceDeps,
  complianceRead,
  complianceWrite,
  requireMember,
} from "../compliance/context-pg.ts";
import { decodeComplianceFile, fileKey } from "../compliance/files.ts";
import { lockForEvidence, recomputeControls } from "../hub/writers/control-state-pg.ts";
import type { EvidenceStoreService } from "./evidence-store.ts";

/**
 * The Postgres adapter of `EvidenceStore`: each call is one compliance transaction. A proof's
 * file goes to private storage inside the write. The hub's control-state writer is an effect,
 * which `ctx.run` runs inside the transaction.
 */

/** Proofs whose origin a member, the agent or a workflow made; the hub owns signal proofs. */
const MEMBER_ORIGINS = new Set(["member", "agent", "workflow"]);

export function pgEvidenceStore(deps: ComplianceDeps): EvidenceStoreService {
  const write = complianceWrite(deps);
  const read = complianceRead(deps);

  return {
    addProof: (actor, evidenceId, input, origin) => {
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
      });
    },

    updateEvidence: (actor, id, input) =>
      write(actor, "update evidence", async ({ tx, caller, now, event, run }) => {
        const { workspaceId } = caller;

        // The recompute below locks controls and then this item: take both first, in that order.
        await run(lockForEvidence(tx, workspaceId, [id]));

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
          await run(
            recomputeControls(
              tx,
              { workspaceId, now, emit: event },
              { controlIds: [], evidenceIds: [id] },
            ),
          );
        }
      }),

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
      }),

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
