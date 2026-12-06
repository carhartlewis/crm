import { signalProofValidUntil } from "@comp/compliance/state";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect } from "effect";
import { type StoreError, storeCall } from "../../../platform/failures.ts";
import type { DbTx } from "../../../platform/txid.ts";
import { insertSignalProof, revokeSignalProofs } from "./columns/signal-columns-pg.ts";
import { emitEvent, type WriteScope } from "./emit-pg.ts";
import { storedProof } from "./stored-proof.ts";

/**
 * `EvidenceWriter` (spec 8.4): the only writer of proofs with `origin_kind = 'signal'`. A pass
 * signal with proof proves the items it names (its evidence codes, else the control's `ATT-`
 * item), with origin key `signal:<signalId>:<sourceVersion>`; a new source version revokes the
 * proof of the old one. A fail or void signal revokes its proofs; an accepted one changes none.
 */

/** The origin key of a signal's proof for one source version. */
export const signalOriginKey = (signalId: string, sourceVersion: string) =>
  `signal:${signalId}:${sourceVersion}`;

export type ProofSync =
  | { readonly kind: "proved"; readonly added: number; readonly revoked: number }
  | { readonly kind: "revoked"; readonly revoked: number }
  | { readonly kind: "kept" }
  | { readonly kind: "no_evidence_item"; readonly revoked: number };

const emitRevoked = Effect.fnUntraced(function* (
  scope: WriteScope,
  revoked: readonly { readonly id: string; readonly evidenceId: string }[],
) {
  for (const proof of revoked) {
    yield* emitEvent(scope, {
      type: "evidence_proof.revoked",
      subjectId: proof.id,
      payload: { evidenceId: proof.evidenceId, originKind: "signal" },
    });
  }
});

/**
 * Why a failing signal's proofs go: a finding that a scan saw after its fix was verified was
 * found again by that scan (spec 9.1.6); anything else now fails its check.
 */
const failReason = (
  tx: DbTx,
  workspaceId: string,
  signal: { readonly sourceKind: string; readonly sourceId: string },
) =>
  storeCall("hub.signalFailReason", async () => {
    if (signal.sourceKind === "vendor_finding") {
      const finding = await tx.orm.public.VendorFinding.where({ workspaceId, id: signal.sourceId })
        .select("lastScanId", "lastSeenAt", "verifiedAt")
        .first();

      if (finding?.lastScanId && finding.verifiedAt && finding.lastSeenAt > finding.verifiedAt) {
        return `Found again by scan ${finding.lastScanId}`;
      }
    }

    return "The check now fails.";
  });

/** A signal's control and the evidence items it links. */
const proofTargets = (tx: DbTx, workspaceId: string, scfControlId: string) =>
  storeCall("hub.signalProofTargets", async () => {
    const control = await tx.orm.public.Control.where({ workspaceId, scfId: scfControlId }).first();

    const links = control
      ? await tx.orm.public.EvidenceControl.where({ workspaceId, controlId: control.id })
          .select("evidenceId")
          .all()
      : [];

    const items =
      links.length === 0
        ? []
        : await tx.orm.public.Evidence.where({ workspaceId })
            .where((row) => row.id.in(links.map((link) => link.evidenceId)))
            .select("id", "code", "notApplicableReason", "automationPausedAt")
            .all();

    return { control, items };
  });

/** Brings one signal's proofs in line with its current outcome and source version. */
export const syncSignalProofs = Effect.fn("EvidenceWriter.sync")(function* (
  tx: DbTx,
  scope: WriteScope,
  signalId: string,
): Effect.fn.Return<ProofSync, StoreError> {
  const { workspaceId, now } = scope;

  const signal = yield* storeCall("hub.readSignal", () =>
    tx.orm.public.ControlSignal.where({ workspaceId, id: signalId }).first(),
  );

  const revokeAll = Effect.fnUntraced(function* (reason: string) {
    const revoked = yield* revokeSignalProofs(tx, {
      workspaceId,
      signalId,
      keep: null,
      keepItems: [],
      reason,
      at: now,
    });

    yield* emitRevoked(scope, revoked);

    return revoked.length;
  });

  if (!signal) {
    return { kind: "revoked", revoked: yield* revokeAll("The signal is gone.") };
  }

  if (signal.outcome === "accepted") return { kind: "kept" };

  const proof = signal.outcome === "pass" ? storedProof(signal.proofDetails) : null;
  const summary = signal.proofSummary;

  if (!proof || summary === null) {
    const reason =
      signal.outcome === "fail"
        ? yield* failReason(tx, workspaceId, signal)
        : "The check no longer applies.";

    return { kind: "revoked", revoked: yield* revokeAll(reason) };
  }

  const { control, items } = yield* proofTargets(tx, workspaceId, signal.scfControlId);

  const applicable = items.filter((item) => item.notApplicableReason === null);
  const named = applicable.filter((item) => proof.evidenceCodes.includes(item.code));

  const chosen =
    named.length > 0
      ? named
      : applicable.filter((item) => item.code === `ATT-${signal.scfControlId}`);

  // A paused item takes no new signal proof and keeps the one it has.
  const targets = chosen.filter((item) => item.automationPausedAt === null);
  const paused = chosen.filter((item) => item.automationPausedAt !== null);
  const originKey = signalOriginKey(signal.id, signal.sourceVersion);
  let added = 0;

  const collectedAt = proof.collectedAt ? new Date(proof.collectedAt) : now;

  const validUntil = signalProofValidUntil(
    proof.validUntil ? new Date(proof.validUntil) : null,
    collectedAt,
    control?.cadence ?? null,
  );

  for (const item of targets) {
    const id = yield* insertSignalProof(tx, {
      id: createId(ID_PREFIXES.evidence_proof),
      workspaceId,
      evidenceId: item.id,
      originKey,
      sourceKind: signal.sourceKind,
      sourceId: signal.sourceId,
      summary,
      details: proof.details,
      collectedAt,
      validUntil,
    });

    if (!id) continue;

    added += 1;

    yield* emitEvent(scope, {
      type: "evidence_proof.added",
      subjectId: id,
      payload: { evidenceId: item.id, originKind: "signal" },
    });
  }

  const revoked = yield* revokeSignalProofs(tx, {
    workspaceId,
    signalId,
    keep: originKey,
    keepItems: [...targets, ...paused].map((item) => item.id),
    reason: "A newer proof of the same check replaces it.",
    at: now,
  });

  yield* emitRevoked(scope, revoked);

  if (chosen.length === 0) {
    scope.log?.(
      `hub: no_evidence_item for signal ${signal.id} (${signal.sourceKind} on ${signal.scfControlId})`,
    );

    return { kind: "no_evidence_item", revoked: revoked.length };
  }

  return { kind: "proved", added, revoked: revoked.length };
});
