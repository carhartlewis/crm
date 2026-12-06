import type { Actor } from "../../records/record-writes.ts";
import { notFound } from "../context.ts";
import { type ComplianceDeps, complianceRead } from "../context-pg.ts";

/** Vendor and risk reads for the agent's `comp__` tools (spec 11), times as ISO strings. */

const iso = (date: Date | null) => (date ? date.toISOString() : null);

export function vendorRiskReads(deps: ComplianceDeps) {
  const read = complianceRead(deps);

  return {
    vendors: (actor: Actor) =>
      read(actor, "list vendors", async ({ tx, caller }) => {
        const rows = await tx.orm.public.Vendor.where({ workspaceId: caller.workspaceId })
          .orderBy((row) => row.name.asc())
          .all();

        return {
          vendors: rows.map((row) => ({
            id: row.id,
            name: row.name,
            domain: row.domain,
            integration: row.integration,
            criticality: row.criticality,
            status: row.status,
            owner_user_id: row.ownerUserId,
            is_subprocessor: row.isSubprocessor,
            review_due_at: iso(row.reviewDueAt),
          })),
        };
      }),

    vendor: (actor: Actor, id: string) =>
      read(actor, "read vendor", async ({ tx, caller }) => {
        const { workspaceId } = caller;
        const vendor = await tx.orm.public.Vendor.where({ workspaceId, id }).first();

        if (!vendor) throw notFound("vendor");

        const documents = await tx.orm.public.VendorDocument.where({ workspaceId, vendorId: id })
          .select("id", "kind", "status", "validUntil", "opinion", "exceptionCount", "createdAt")
          .all();

        // The workspace's connections of the vendor and the caller's own; never credentials.
        const connections = (
          await tx.orm.public.Connection.where({ workspaceId, vendorId: id })
            .select(
              "id",
              "key",
              "userId",
              "accountKey",
              "access",
              "status",
              "lastError",
              "scanIntervalMinutes",
              "lastScanAt",
              "nextScanAt",
            )
            .all()
        ).filter((row) => row.userId === null || row.userId === caller.userId);

        return {
          id: vendor.id,
          name: vendor.name,
          domain: vendor.domain,
          integration: vendor.integration,
          criticality: vendor.criticality,
          status: vendor.status,
          owner_user_id: vendor.ownerUserId,
          data_shared: vendor.dataShared,
          is_subprocessor: vendor.isSubprocessor,
          inherent_score: vendor.inherentScore,
          residual_score: vendor.residualScore,
          review_due_at: iso(vendor.reviewDueAt),
          documents: documents.map((document) => ({
            id: document.id,
            kind: document.kind,
            status: document.status,
            valid_until: iso(document.validUntil),
            opinion: document.opinion,
            exception_count: document.exceptionCount,
            uploaded_at: iso(document.createdAt),
          })),
          connections: connections.map((row) => ({
            id: row.id,
            key: row.key,
            personal: row.userId !== null,
            account: row.accountKey,
            access: row.access,
            status: row.status,
            last_error: row.lastError,
            scan_interval_minutes: row.scanIntervalMinutes,
            last_scan_at: iso(row.lastScanAt),
            next_scan_at: iso(row.nextScanAt),
          })),
        };
      }),

    risks: (actor: Actor, filter: { readonly status?: string | undefined }) =>
      read(actor, "list risks", async ({ tx, caller }) => {
        const rows = await tx.orm.public.Risk.where({ workspaceId: caller.workspaceId })
          .where((row) => row.archivedAt.isNull())
          .orderBy((row) => row.createdAt.desc())
          .all();

        return {
          risks: rows
            .filter((row) => (filter.status ? row.status === filter.status : row.status === "open"))
            .map((row) => ({
              id: row.id,
              title: row.title,
              status: row.status,
              treatment: row.treatment,
              owner_user_id: row.ownerUserId,
              source_kind: row.sourceKind,
              review_due_at: iso(row.reviewDueAt),
              residual_likelihood: row.residualLikelihood,
              residual_impact: row.residualImpact,
            })),
        };
      }),

    risk: (actor: Actor, id: string) =>
      read(actor, "read risk", async ({ tx, caller }) => {
        const { workspaceId } = caller;
        const risk = await tx.orm.public.Risk.where({ workspaceId, id }).first();

        if (!risk) throw notFound("risk");

        const links = await tx.orm.public.RiskControl.where({ workspaceId, riskId: id }).all();

        const controls =
          links.length === 0
            ? []
            : await tx.orm.public.Control.where({ workspaceId })
                .where((row) => row.id.in(links.map((link) => link.controlId)))
                .select("id", "scfId", "name")
                .all();

        const acceptances = await tx.orm.public.RiskAcceptance.where({ workspaceId, riskId: id })
          .orderBy((row) => row.createdAt.desc())
          .all();

        return {
          id: risk.id,
          title: risk.title,
          description: risk.description,
          category: risk.category,
          scf_risk_id: risk.scfRiskId,
          source_kind: risk.sourceKind,
          source_id: risk.sourceId,
          owner_user_id: risk.ownerUserId,
          status: risk.status,
          treatment: risk.treatment,
          treatment_note: risk.treatmentNote,
          review_due_at: iso(risk.reviewDueAt),
          inherent: { likelihood: risk.inherentLikelihood, impact: risk.inherentImpact },
          residual: { likelihood: risk.residualLikelihood, impact: risk.residualImpact },
          controls: links.map((link) => ({
            control_id: link.controlId,
            scf_id: controls.find((control) => control.id === link.controlId)?.scfId ?? null,
            source: link.source,
          })),
          acceptances: acceptances.map((acceptance) => ({
            id: acceptance.id,
            accepted_by_id: acceptance.acceptedById,
            note: acceptance.note,
            expires_at: iso(acceptance.expiresAt),
            revoked_at: iso(acceptance.revokedAt),
          })),
        };
      }),
  };
}
