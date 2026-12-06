import {
  ACCEPTANCE_MAX_DAYS,
  acceptanceExpiryProblem,
  isOneOf,
  LINKED_BY,
} from "@comp/core/compliance";
import { ID_PREFIXES } from "@comp/core/ids";
import {
  invalid,
  notFound,
  optionalText,
  parseTime,
  requireId,
  requireManager,
} from "../compliance/context.ts";
import {
  type ComplianceDeps,
  complianceRead,
  complianceWrite,
  type WriteCtx,
} from "../compliance/context-pg.ts";
import { activeLinks } from "../hub/writers/links-pg.ts";
import { ensureRiskForSource } from "../hub/writers/risks-pg.ts";
import { updateLinksIn } from "./vendor-finding-links-pg.ts";
import {
  FINDING_LIST_LIMIT,
  iso,
  rowOf,
  type SetFindingStatusInput,
} from "./vendor-finding-rows.ts";
import type { VendorFindingsStoreService } from "./vendor-findings-store.ts";

/**
 * The Postgres adapter of `VendorFindingsStore`. `wont_fix` with an acceptance runs in one
 * transaction: the finding's risk (`RiskWriter.ensureForSource`, linked to the finding's
 * controls), the acceptance, the status, and `vendor_finding.status_changed` and `risk.accepted`.
 */

const level = (value: number, field: string) => {
  if (!Number.isInteger(value) || value < 1 || value > 5) throw invalid(`${field} is 1 to 5.`);

  return value;
};

async function setStatusIn(
  { tx, caller, now, run, event }: WriteCtx,
  id: string,
  input: SetFindingStatusInput,
) {
  const { workspaceId } = caller;
  const finding = await tx.orm.public.VendorFinding.where({ workspaceId, id }).first();

  if (!finding) throw notFound("finding");

  const high = finding.severity === "critical" || finding.severity === "high";

  // Checked before the write; a concurrent severity change still needs an acceptance.
  if (input.status === "wont_fix" && high && !input.acceptance) {
    throw invalid("A high or critical finding needs a risk acceptance first.");
  }

  if (input.acceptance && input.status !== "wont_fix") {
    throw invalid("Only won't fix takes an acceptance.");
  }

  let riskId = finding.riskId;

  if (input.acceptance) {
    requireManager(caller, "accept a finding's risk");

    const acceptance = input.acceptance;
    const acceptanceId = requireId(ID_PREFIXES.risk_acceptance, acceptance.id, "acceptance");
    const known = await tx.orm.public.RiskAcceptance.where({ id: acceptanceId }).first();

    if (known) {
      if (known.workspaceId !== workspaceId || known.riskId !== finding.riskId) {
        throw invalid("That acceptance id is taken.");
      }

      return;
    }

    const expiresAt = parseTime(acceptance.expires_at, "The expiry");

    if (!expiresAt) throw invalid("An acceptance needs an expiry after today.");

    const problem = acceptanceExpiryProblem(expiresAt, now);

    if (problem === "past") throw invalid("An acceptance needs an expiry after today.");

    if (problem === "too_late")
      throw invalid(`An acceptance expires within ${ACCEPTANCE_MAX_DAYS} days.`);

    const residualLikelihood = level(acceptance.residual_likelihood, "The residual likelihood");
    const residualImpact = level(acceptance.residual_impact, "The residual impact");

    const vendor = await tx.orm.public.Vendor.where({ workspaceId, id: finding.vendorId })
      .select("ownerUserId")
      .first();

    const links = await run(activeLinks(tx, workspaceId, "vendor_finding", id));

    const controls =
      links.length === 0
        ? []
        : await tx.orm.public.Control.where({ workspaceId })
            .where((row) => row.scfId.in(links.map((link) => link.scfControlId)))
            .select("id")
            .all();

    // 1 and 2: the finding's risk, linked to its controls (`RiskWriter`, spec 5.6).
    const risk = await run(
      ensureRiskForSource(
        tx,
        { workspaceId, now, emit: event },
        {
          sourceKind: "vendor_finding",
          sourceId: id,
          title: `${finding.checkTitle} on ${finding.resourceId}`.slice(0, 300),
          description: null,
          scfRiskId: null,
          category: null,
          ownerUserId: vendor?.ownerUserId ?? caller.userId,
          controlIds: controls.map((control) => control.id),
        },
      ),
    );

    riskId = risk.riskId;

    // 3: the acceptance.
    await tx.orm.public.RiskAcceptance.create({
      id: acceptanceId,
      workspaceId,
      riskId,
      acceptedById: caller.userId,
      note: optionalText(acceptance.note, "The note", 4000) ?? null,
      residualLikelihood,
      residualImpact,
      expiresAt,
    });

    await tx.orm.public.Risk.where({ id: riskId }).update({
      treatment: "accept",
      residualLikelihood,
      residualImpact,
      updatedAt: now,
    });

    await event({ type: "risk.accepted", subjectId: acceptanceId, payload: { riskId } });
  }

  if (input.status === finding.status && riskId === finding.riskId) return;

  // 4: the status, and who closed it: a person's close is closed for good (9.1.6).
  const open = input.status === "open" || input.status === "in_progress";

  await tx.orm.public.VendorFinding.where({ id }).update({
    status: input.status,
    resolvedBy: open ? null : "member",
    riskId,
    updatedAt: now,
  });

  // 5: the events.
  if (input.status !== finding.status) {
    await event({
      type: "vendor_finding.status_changed",
      subjectId: id,
      payload: { status: input.status },
    });
  }
}

export function pgVendorFindingsStore(deps: ComplianceDeps): VendorFindingsStoreService {
  const write = complianceWrite(deps);
  const read = complianceRead(deps);

  return {
    list: (actor, filters) =>
      read(actor, "list vendor findings", async ({ tx, caller }) => {
        const { workspaceId } = caller;

        const linked = filters.control
          ? (
              await tx.orm.public.SourceControlLink.where({
                workspaceId,
                sourceKind: "vendor_finding",
                scfControlId: filters.control,
              })
                .where((row) => row.removedAt.isNull())
                .select("sourceId")
                .all()
            ).map((row) => row.sourceId)
          : null;

        if (linked !== null && linked.length === 0) return [];

        let query = tx.orm.public.VendorFinding.where({ workspaceId });

        if (filters.vendor_id) query = query.where({ vendorId: filters.vendor_id });

        if (filters.severity) query = query.where({ severity: filters.severity });

        if (filters.status) query = query.where({ status: filters.status });

        if (linked) query = query.where((row) => row.id.in(linked));

        const rows = await query
          .orderBy((row) => row.lastSeenAt.desc())
          .limit(FINDING_LIST_LIMIT)
          .all();

        return rows.map(rowOf);
      }),

    get: (actor, id) =>
      read(actor, "read vendor finding", async ({ tx, caller }) => {
        const { workspaceId } = caller;
        const row = await tx.orm.public.VendorFinding.where({ workspaceId, id }).first();

        if (!row) throw notFound("finding");

        const links = await tx.orm.public.SourceControlLink.where({
          workspaceId,
          sourceKind: "vendor_finding",
          sourceId: id,
        })
          .orderBy((link) => link.scfControlId.asc())
          .all();

        return {
          ...rowOf(row),
          details: row.details,
          links: links.map((link) => ({
            scf_control_id: link.scfControlId,
            linked_by: isOneOf(LINKED_BY, link.linkedBy) ? link.linkedBy : "jev",
            confidence: link.confidence,
            evidence_code: link.evidenceCode,
            removed_at: iso(link.removedAt),
          })),
        };
      }),

    isHigh: (actor, id) =>
      read(actor, "read vendor finding", async ({ tx, caller }) => {
        const finding = await tx.orm.public.VendorFinding.where({
          workspaceId: caller.workspaceId,
          id,
        })
          .select("severity")
          .first();

        if (!finding) throw notFound("finding");

        return finding.severity === "critical" || finding.severity === "high";
      }),

    setStatus: (actor, id, input) =>
      write(actor, "set finding status", (ctx) => setStatusIn(ctx, id, input)),

    updateLinks: (actor, input) =>
      write(actor, "update control links", (ctx) => updateLinksIn(ctx, input)),
  };
}
