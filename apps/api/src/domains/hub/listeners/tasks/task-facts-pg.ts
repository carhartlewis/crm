import type { FailSignalFacts } from "@comp/compliance/tasks";
import { EVIDENCE_FREQUENCIES, isOneOf, SEVERITIES, SIGNAL_OUTCOMES } from "@comp/core/compliance";
import { storeCall } from "../../../../platform/failures.ts";
import type { DbTx } from "../../../../platform/txid.ts";
import { workspaceOwner } from "../../../compliance/context-pg.ts";
import { findingSourceFacts } from "../../../vendors/vendor-findings-tasks-pg.ts";

/**
 * The facts the core task rules read (spec 8.4.1), each one named read of current rows in the
 * delivery's transaction. The planners of `@comp/compliance/tasks` decide from them.
 */

/** The workspace's first owner, who takes hub tasks no one else owns. */
export const ownerOf = (tx: DbTx, workspaceId: string) =>
  storeCall("hub.tasks.workspaceOwner", () => workspaceOwner(tx, workspaceId));

/** What a member reads for a source, and who owns it. */
async function sourceFacts(tx: DbTx, workspaceId: string, kind: string, id: string) {
  switch (kind) {
    case "vendor": {
      const vendor = await tx.orm.public.Vendor.where({ workspaceId, id }).first();

      return { title: vendor?.name ?? "a vendor", ownerUserId: vendor?.ownerUserId ?? null };
    }

    case "policy": {
      const policy = await tx.orm.public.Policy.where({ workspaceId, id }).first();

      return { title: policy?.name ?? "a policy", ownerUserId: policy?.ownerUserId ?? null };
    }

    case "risk_acceptance": {
      const acceptance = await tx.orm.public.RiskAcceptance.where({ workspaceId, id }).first();

      const risk = acceptance
        ? await tx.orm.public.Risk.where({ workspaceId, id: acceptance.riskId }).first()
        : null;

      return {
        title: risk ? `the accepted risk ${risk.title}` : "an accepted risk",
        ownerUserId: risk?.ownerUserId ?? null,
      };
    }

    case "vendor_finding":
      return findingSourceFacts(tx, workspaceId, id);
    case "risk_register":
      return { title: "the risk register", ownerUserId: null };
    default:
      return { title: `${kind.replaceAll("_", " ")} ${id}`, ownerUserId: null };
  }
}

/** The Fail signal rule's facts for one source: its signals, their controls, its owner. */
export const failSignalFacts = (
  tx: DbTx,
  workspaceId: string,
  sourceKind: string,
  sourceId: string,
) =>
  storeCall("hub.tasks.failSignalFacts", async (): Promise<FailSignalFacts> => {
    const rows = await tx.orm.public.ControlSignal.where({ workspaceId, sourceKind, sourceId })
      .select("outcome", "severity", "fixBy", "scfControlId")
      .all();

    const controls =
      rows.length === 0
        ? []
        : await tx.orm.public.Control.where({ workspaceId })
            .where((row) => row.scfId.in(rows.map((signal) => signal.scfControlId)))
            .select("id", "scfId", "ownerUserId", "weight", "inScope")
            .all();

    const source = await sourceFacts(tx, workspaceId, sourceKind, sourceId);

    return {
      sourceKind,
      sourceId,
      sourceTitle: source.title,
      sourceOwnerUserId: source.ownerUserId,
      workspaceOwnerUserId: await workspaceOwner(tx, workspaceId),
      signals: rows.flatMap((signal) => {
        if (!isOneOf(SIGNAL_OUTCOMES, signal.outcome)) return [];

        const control = controls.find((row) => row.scfId === signal.scfControlId);

        return [
          {
            outcome: signal.outcome,
            severity:
              signal.severity !== null && isOneOf(SEVERITIES, signal.severity)
                ? signal.severity
                : null,
            fixBy: signal.fixBy,
            control: control
              ? {
                  id: control.id,
                  ownerUserId: control.ownerUserId,
                  weight: control.weight,
                  inScope: control.inScope,
                }
              : null,
          },
        ];
      }),
    };
  });

/**
 * The Evidence due rule's facts for one item: the item, its proofs, and the first control it
 * serves; null when the item is gone or has no frequency the rule knows.
 */
export const evidenceDueFacts = (tx: DbTx, workspaceId: string, evidenceId: string) =>
  storeCall("hub.tasks.evidenceDueFacts", async () => {
    const evidence = await tx.orm.public.Evidence.where({ workspaceId, id: evidenceId }).first();

    if (!evidence || !isOneOf(EVIDENCE_FREQUENCIES, evidence.frequency)) return null;

    const proofs = await tx.orm.public.EvidenceProof.where({ workspaceId, evidenceId })
      .select("revokedAt", "validUntil")
      .all();

    const first = await tx.orm.public.EvidenceControl.where({ workspaceId, evidenceId })
      .orderBy((row) => row.controlId.asc())
      .first();

    const control = first
      ? await tx.orm.public.Control.where({ workspaceId, id: first.controlId }).first()
      : null;

    return { evidence, proofs, control };
  });

/** A risk and its live acceptance, the one that expires last; null when the risk is gone. */
export const acceptanceFacts = (tx: DbTx, workspaceId: string, riskId: string) =>
  storeCall("hub.tasks.acceptanceFacts", async () => {
    const risk = await tx.orm.public.Risk.where({ workspaceId, id: riskId }).first();

    if (!risk) return null;

    const live = await tx.orm.public.RiskAcceptance.where({ workspaceId, riskId })
      .where((row) => row.revokedAt.isNull())
      .orderBy((row) => row.expiresAt.desc())
      .first();

    return { risk, live };
  });

/** The title a finding's risk shows: its check and resource (spec 9.1.6). */
export const findingTitle = (tx: DbTx, workspaceId: string, findingId: string) =>
  storeCall(
    "hub.tasks.findingTitle",
    async () => (await findingSourceFacts(tx, workspaceId, findingId)).title,
  );

/**
 * The person check rule's facts for one person: the person, their manager, their checks and the
 * published policy versions; null when the person is gone.
 */
export const personCheckFacts = (tx: DbTx, workspaceId: string, personId: string) =>
  storeCall("hub.tasks.personCheckFacts", async () => {
    const person = await tx.orm.public.Person.where({ workspaceId, id: personId }).first();

    if (!person) return null;

    const manager = person.managerPersonId
      ? await tx.orm.public.Person.where({ workspaceId, id: person.managerPersonId }).first()
      : null;

    const checks = await tx.orm.public.PersonCheck.where({ workspaceId, personId })
      .select("kind", "subjectId", "status", "validUntil")
      .all();

    const published = await tx.orm.public.Policy.where({ workspaceId, status: "published" })
      .select("publishedVersionId")
      .all();

    const versions = published.flatMap((policy) =>
      policy.publishedVersionId ? [policy.publishedVersionId] : [],
    );

    return { person, manager, checks, versions };
  });

/** A policy by id; null when it is gone. */
export const readPolicy = (tx: DbTx, workspaceId: string, policyId: string) =>
  storeCall("hub.tasks.readPolicy", () =>
    tx.orm.public.Policy.where({ workspaceId, id: policyId }).first(),
  );

/** A browser sign-in as the sign-in rule reads it; null when it is gone. */
export const readSignin = (tx: DbTx, workspaceId: string, signinId: string) =>
  storeCall("hub.tasks.readSignin", () =>
    tx.orm.public.BrowserSignin.where({ workspaceId, id: signinId })
      .select("label", "status", "ownerUserId", "lostAt")
      .first(),
  );

/** The drift fact of a decided policy version, as stored. */
export const readPolicyVersion = (
  tx: DbTx,
  workspaceId: string,
  policyId: string,
  versionId: string,
) =>
  storeCall("hub.tasks.readPolicyVersion", () =>
    tx.orm.public.PolicyVersion.where({ workspaceId, policyId, id: versionId })
      .select("source", "driftFact")
      .first(),
  );
