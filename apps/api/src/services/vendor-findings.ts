import { LINK_ADAPTERS } from "@comp/compliance/adapters";
import { AcceptanceRequired } from "@comp/core/api";
import {
  ACCEPTANCE_MAX_DAYS,
  acceptanceExpiryProblem,
  FINDING_RESOLVED_BY,
  FINDING_STATUSES,
  type FindingStatus,
  isOneOf,
  type LinkSourceKind,
  LINKED_BY,
  SEVERITIES,
  type Severity,
} from "@comp/core/compliance";
import { ID_PREFIXES } from "@comp/core/ids";
import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "./compliance/ComplianceKit.ts";
import {
  type ComplianceDeps,
  type ComplianceError,
  complianceRead,
  complianceWrite,
  invalid,
  notFound,
  optionalText,
  parseTime,
  requireId,
  requireManager,
  txidOf,
} from "./compliance/context.ts";
import { workspaceRelease } from "./hub/listeners/control-link.ts";
import { activeLinks, writeMemberLinks } from "./hub/writers/links.ts";
import { ensureRiskForSource } from "./hub/writers/risks.ts";
import { pentestFindingExists } from "./pentests/sources.ts";
import type { Actor } from "./record-writes.ts";
import type { DbTx } from "./txid.ts";

/**
 * Vendor findings (spec 9.1.6, 11, 12): any member lists them, reads one with its Prowler result
 * and links, and sets a status. `wont_fix` on a high or critical finding needs a risk acceptance
 * with an expiry, which only owners and admins send; then one transaction finds or makes the
 * finding's risk (`RiskWriter.ensureForSource`, linked to the finding's controls), adds the
 * acceptance, sets the status, and records `vendor_finding.status_changed` and `risk.accepted`.
 * Members also edit a source's control links (`PATCH /api/control-links`) through `LinkWriter`.
 */

export interface VendorFindingRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly vendor_id: string;
  readonly connection_id: string | null;
  readonly fingerprint: string;
  readonly provider: string;
  readonly account_key: string;
  readonly region: string;
  readonly check_id: string;
  readonly check_title: string;
  readonly service: string | null;
  readonly resource_id: string;
  readonly resource_kind: string | null;
  readonly severity: Severity;
  readonly status: FindingStatus;
  readonly resolved_by: (typeof FINDING_RESOLVED_BY)[number] | null;
  readonly suppressed: boolean;
  readonly suppression_reason: string | null;
  readonly verified_absent: boolean;
  readonly verified_at: string | null;
  readonly verified_scan_id: string | null;
  readonly fix_applied_at: string | null;
  readonly first_found_at: string;
  readonly last_seen_at: string;
  readonly last_scan_id: string | null;
  readonly risk_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface ControlLinkRow {
  readonly scf_control_id: string;
  readonly linked_by: (typeof LINKED_BY)[number];
  readonly confidence: number | null;
  readonly evidence_code: string | null;
  readonly removed_at: string | null;
}

export interface VendorFindingDetailRow extends VendorFindingRow {
  readonly details: unknown;
  readonly links: readonly ControlLinkRow[];
}

export interface FindingFilters {
  readonly vendor_id?: string | undefined;
  readonly severity?: Severity | undefined;
  readonly status?: FindingStatus | undefined;
  /** An SCF control id: the findings linked to it. */
  readonly control?: string | undefined;
}

export interface FindingAcceptanceInput {
  readonly id: string;
  readonly note?: string | null | undefined;
  readonly residual_likelihood: number;
  readonly residual_impact: number;
  readonly expires_at: string;
}

export interface SetFindingStatusInput {
  readonly status: FindingStatus;
  readonly acceptance?: FindingAcceptanceInput | undefined;
}

export interface ControlLinksInput {
  readonly source_kind: LinkSourceKind;
  readonly source_id: string;
  readonly links: readonly {
    readonly scf_control_id: string;
    readonly evidence_code?: string | null | undefined;
  }[];
}

type Written = Effect.Effect<{ readonly txid: number }, ComplianceError>;

export interface VendorFindingsService {
  readonly list: (
    actor: Actor,
    filters: FindingFilters,
  ) => Effect.Effect<readonly VendorFindingRow[], ComplianceError>;
  readonly get: (
    actor: Actor,
    id: string,
  ) => Effect.Effect<VendorFindingDetailRow, ComplianceError>;
  readonly setStatus: (
    actor: Actor,
    id: string,
    input: SetFindingStatusInput,
  ) => Effect.Effect<{ readonly txid: number }, ComplianceError | AcceptanceRequired>;
  /** `Controls.updateLinks`: a member's edit of a source's control links. */
  readonly updateLinks: (actor: Actor, input: ControlLinksInput) => Written;
}

/** Most findings one list returns. */
export const FINDING_LIST_LIMIT = 500;

const iso = (date: Date | null) => (date ? date.toISOString() : null);

/** A `vendor_finding` row as the ORM reads it. */
interface FindingModel {
  readonly id: string;
  readonly workspaceId: string;
  readonly vendorId: string;
  readonly connectionId: string | null;
  readonly fingerprint: string;
  readonly provider: string;
  readonly accountKey: string;
  readonly region: string;
  readonly checkId: string;
  readonly checkTitle: string;
  readonly service: string | null;
  readonly resourceId: string;
  readonly resourceKind: string | null;
  readonly severity: string;
  readonly status: string;
  readonly resolvedBy: string | null;
  readonly suppressed: boolean;
  readonly suppressionReason: string | null;
  readonly verifiedAbsent: boolean;
  readonly verifiedAt: Date | null;
  readonly verifiedScanId: string | null;
  readonly fixAppliedAt: Date | null;
  readonly firstFoundAt: Date;
  readonly lastSeenAt: Date;
  readonly lastScanId: string | null;
  readonly riskId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

function rowOf(row: FindingModel): VendorFindingRow {
  return {
    id: row.id,
    workspace_id: row.workspaceId,
    vendor_id: row.vendorId,
    connection_id: row.connectionId,
    fingerprint: row.fingerprint,
    provider: row.provider,
    account_key: row.accountKey,
    region: row.region,
    check_id: row.checkId,
    check_title: row.checkTitle,
    service: row.service,
    resource_id: row.resourceId,
    resource_kind: row.resourceKind,
    severity: isOneOf(SEVERITIES, row.severity) ? row.severity : "medium",
    status: isOneOf(FINDING_STATUSES, row.status) ? row.status : "open",
    resolved_by:
      row.resolvedBy !== null && isOneOf(FINDING_RESOLVED_BY, row.resolvedBy)
        ? row.resolvedBy
        : null,
    suppressed: row.suppressed,
    suppression_reason: row.suppressionReason,
    verified_absent: row.verifiedAbsent,
    verified_at: iso(row.verifiedAt),
    verified_scan_id: row.verifiedScanId,
    fix_applied_at: iso(row.fixAppliedAt),
    first_found_at: row.firstFoundAt.toISOString(),
    last_seen_at: row.lastSeenAt.toISOString(),
    last_scan_id: row.lastScanId,
    risk_id: row.riskId,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

const level = (value: number, field: string) => {
  if (!Number.isInteger(value) || value < 1 || value > 5) throw invalid(`${field} is 1 to 5.`);

  return value;
};

/**
 * Whether each SCF control exists in the workspace's release, with its ERL items. A control the
 * source is not linked to yet must be in scope in the workspace: a member never moves a source
 * onto a control that counts toward no framework.
 */
async function checkLinkTargets(
  tx: DbTx,
  workspaceId: string,
  input: Pick<ControlLinksInput, "source_kind" | "source_id" | "links">,
) {
  const { links } = input;

  if (links.length === 0) return;

  const releaseId = await workspaceRelease(tx, workspaceId);

  if (!releaseId) throw invalid("Adopt a framework before you link controls.");

  const ids = [...new Set(links.map((link) => link.scf_control_id))];

  const controls = await tx.orm.public.ScfControl.where({ releaseId })
    .where((row) => row.id.in(ids))
    .select("id")
    .all();

  const known = new Set(controls.map((control) => control.id));
  const unknown = ids.filter((id) => !known.has(id));

  if (unknown.length > 0) throw invalid(`No SCF control ${unknown.join(", ")}.`);

  const linked = new Set(
    (await activeLinks(tx, workspaceId, input.source_kind, input.source_id)).map(
      (link) => link.scfControlId,
    ),
  );

  const added = ids.filter((id) => !linked.has(id));

  if (added.length > 0) {
    const inScope = await tx.orm.public.Control.where({ workspaceId, inScope: true })
      .where((row) => row.scfId.in(added))
      .select("scfId")
      .all();

    const scoped = new Set(inScope.map((control) => control.scfId));
    const outside = added.filter((id) => !scoped.has(id));

    if (outside.length > 0) {
      throw invalid(`${outside.join(", ")} is not in scope in this workspace's frameworks.`);
    }
  }

  const items = links.flatMap((link) =>
    link.evidence_code ? [{ control: link.scf_control_id, code: link.evidence_code }] : [],
  );

  if (items.length === 0) return;

  const rows = await tx.orm.public.ScfEvidenceRequestControl.where({ releaseId })
    .where((row) => row.erlId.in([...new Set(items.map((item) => item.code))]))
    .select("erlId", "controlId")
    .all();

  for (const item of items) {
    if (!rows.some((row) => row.erlId === item.code && row.controlId === item.control)) {
      throw invalid(`${item.code} is not an evidence item of ${item.control}.`);
    }
  }
}

/** Whether a link source exists in the workspace. */
async function sourceExists(tx: DbTx, workspaceId: string, kind: LinkSourceKind, id: string) {
  switch (kind) {
    case "vendor_finding":
      return (await tx.orm.public.VendorFinding.where({ workspaceId, id }).first()) !== null;
    case "vendor_requirement":
      return (await tx.orm.public.VendorRequirement.where({ workspaceId, id }).first()) !== null;
    case "pentest_finding":
      return pentestFindingExists(tx, workspaceId, id);
  }
}

const LINK_SOURCE_NAMES = {
  vendor_finding: "finding",
  vendor_requirement: "requirement",
  pentest_finding: "pentest finding",
} as const satisfies Record<LinkSourceKind, string>;

export function makeVendorFindings(deps: ComplianceDeps): VendorFindingsService {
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

    setStatus: (actor, id, input) =>
      read(actor, "read vendor finding", async ({ tx, caller }) => {
        const finding = await tx.orm.public.VendorFinding.where({
          workspaceId: caller.workspaceId,
          id,
        })
          .select("severity")
          .first();

        if (!finding) throw notFound("finding");

        return finding.severity === "critical" || finding.severity === "high";
      }).pipe(
        Effect.andThen(
          (high): Effect.Effect<void, AcceptanceRequired> =>
            input.status === "wont_fix" && high && !input.acceptance
              ? Effect.fail(
                  new AcceptanceRequired({
                    message:
                      "A high or critical finding needs a risk acceptance with an expiry before it is won't fix.",
                  }),
                )
              : Effect.void,
        ),
        Effect.andThen(() => setStatusWrite(actor, id, input)),
      ),

    updateLinks: (actor, input) => updateLinksWrite(actor, input),
  };

  function setStatusWrite(actor: Actor, id: string, input: SetFindingStatusInput) {
    return write(actor, "set finding status", async ({ tx, caller, now, event }) => {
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

        const links = await activeLinks(tx, workspaceId, "vendor_finding", id);

        const controls =
          links.length === 0
            ? []
            : await tx.orm.public.Control.where({ workspaceId })
                .where((row) => row.scfId.in(links.map((link) => link.scfControlId)))
                .select("id")
                .all();

        // 1 and 2: the finding's risk, linked to its controls (`RiskWriter`, spec 5.6).
        const risk = await ensureRiskForSource(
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
    }).pipe(Effect.map(txidOf));
  }

  function updateLinksWrite(actor: Actor, input: ControlLinksInput): Written {
    return write(actor, "update control links", async ({ tx, caller, now, event }) => {
      const { workspaceId } = caller;

      if (!(await sourceExists(tx, workspaceId, input.source_kind, input.source_id))) {
        throw notFound(LINK_SOURCE_NAMES[input.source_kind]);
      }

      await checkLinkTargets(tx, workspaceId, input);

      const { links } = LINK_ADAPTERS[input.source_kind];

      const fallback =
        links.by === "jev" && links.fallback
          ? { scfControlId: links.fallback, evidenceCode: links.fallbackEvidenceCode }
          : null;

      const changed = await writeMemberLinks(
        tx,
        { workspaceId, now, emit: event },
        input.source_kind,
        input.source_id,
        input.links.map((link) => ({
          scfControlId: link.scf_control_id,
          evidenceCode: link.evidence_code,
        })),
        fallback,
      );

      if (changed) {
        await event({
          type: "control_link.changed",
          subjectId: input.source_id,
          payload: { sourceKind: input.source_kind },
        });
      }
    }).pipe(Effect.map(txidOf));
  }
}

export class VendorFindings extends Context.Service<VendorFindings, VendorFindingsService>()(
  "@comp/api/services/VendorFindings",
) {
  static readonly layer = Layer.effect(
    VendorFindings,
    Effect.gen(function* () {
      return makeVendorFindings(yield* ComplianceKit);
    }),
  ).pipe(Layer.provide(ComplianceKit.layer));
}
