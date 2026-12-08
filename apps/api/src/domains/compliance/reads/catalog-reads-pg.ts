import type { Actor } from "../../records/record-writes.ts";
import { notFound } from "../context.ts";
import { type ComplianceDeps, complianceRead } from "../context-pg.ts";

/** Evidence, catalog and one-control reads for the agent's `comp__` tools (spec 11, ADR 0058). */

const iso = (date: Date | null) => (date ? date.toISOString() : null);

export function catalogReads(deps: ComplianceDeps) {
  const read = complianceRead(deps);

  return {
    /**
     * Every evidence item an in-scope control asks for, one line each and sorted by code, so the
     * agent weighs a page against the whole list rather than what a search turned up (ADR 0058).
     * With `domains` (SCF domain codes such as `IAC`), only those domains' items, each with what
     * the catalog says it must show.
     */
    evidence: (actor: Actor, domains: readonly string[] = []) =>
      read(actor, "list evidence", async ({ tx, caller }) => {
        const { workspaceId } = caller;
        const wanted = new Set(domains.map((domain) => domain.trim().toUpperCase()));

        // `E-IAC-04` and `ATT-IAC-13.1` are both IAC's.
        const inDomains = (code: string) =>
          wanted.size === 0 || wanted.has(code.split("-")[1] ?? "");

        const controls = await tx.orm.public.Control.where({ workspaceId, inScope: true })
          .select("id", "scfId", "releaseId")
          .all();

        const scfOf = new Map(controls.map((control) => [control.id, control.scfId]));

        const links =
          controls.length === 0
            ? []
            : await tx.orm.public.EvidenceControl.where({ workspaceId })
                .where((row) => row.controlId.in(controls.map((control) => control.id)))
                .select("evidenceId", "controlId")
                .all();

        const controlsOf = new Map<string, string[]>();

        for (const link of links) {
          const scf = scfOf.get(link.controlId);

          if (scf)
            controlsOf.set(link.evidenceId, [...(controlsOf.get(link.evidenceId) ?? []), scf]);
        }

        const items = (
          controlsOf.size === 0
            ? []
            : await tx.orm.public.Evidence.where({ workspaceId, notApplicableReason: null })
                .where((row) => row.id.in([...controlsOf.keys()]))
                .select("id", "code", "name", "frequency", "status")
                .orderBy((row) => row.code.asc())
                .all()
        ).filter((item) => inDomains(item.code));

        // What the catalog says each request item must show, for a list cut to a few domains. A
        // custom control has no release (ADR 0067).
        const releaseId = controls.find((control) => control.releaseId !== null)?.releaseId;
        const codes = items.flatMap((item) => (item.code.startsWith("E-") ? [item.code] : []));

        const requests =
          wanted.size === 0 || !releaseId || codes.length === 0
            ? []
            : await tx.orm.public.ScfEvidenceRequest.where({ releaseId })
                .where((row) => row.id.in(codes))
                .select("id", "description")
                .all();

        const shows = new Map(requests.map((request) => [request.id, request.description]));

        return items.map((item) => ({
          id: item.id,
          code: item.code,
          name: item.name,
          frequency: item.frequency,
          status: item.status,
          controls: (controlsOf.get(item.id) ?? []).toSorted(),
          shows: shows.get(item.code) ?? null,
        }));
      }),

    /** The SCF domains of the workspace's catalog release, code to name. */
    scfDomains: (actor: Actor) =>
      read(actor, "list SCF domains", async ({ tx, caller }) => {
        // A custom control has no release (ADR 0067).
        const control = await tx.orm.public.Control.where({ workspaceId: caller.workspaceId })
          .where((row) => row.releaseId.isNotNull())
          .select("releaseId")
          .first();

        if (!control?.releaseId) return new Map<string, string>();

        const domains = await tx.orm.public.ScfDomain.where({ releaseId: control.releaseId })
          .select("code", "name")
          .all();

        return new Map(domains.map((domain) => [domain.code, domain.name]));
      }),

    control: (actor: Actor, id: string) =>
      read(actor, "read control", async ({ tx, caller }) => {
        const { workspaceId } = caller;

        const control =
          (await tx.orm.public.Control.where({ workspaceId, id }).first()) ??
          (await tx.orm.public.Control.where({ workspaceId, scfId: id.toUpperCase() }).first());

        if (!control) throw notFound("control");

        const links = await tx.orm.public.EvidenceControl.where({
          workspaceId,
          controlId: control.id,
        })
          .select("evidenceId")
          .all();

        const evidence =
          links.length === 0
            ? []
            : await tx.orm.public.Evidence.where({ workspaceId })
                .where((row) => row.id.in(links.map((link) => link.evidenceId)))
                .select(
                  "id",
                  "code",
                  "name",
                  "frequency",
                  "status",
                  "validUntil",
                  "notApplicableReason",
                )
                .all();

        const signals = await tx.orm.public.ControlSignal.where({
          workspaceId,
          scfControlId: control.scfId,
        })
          .select("sourceKind", "sourceId", "outcome", "severity", "fixBy", "proofSummary")
          .all();

        // The live requirements that link it by a live link (ADR 0067).
        const requirementLinks = await tx.orm.public.RequirementControl.where({
          workspaceId,
          controlId: control.id,
        })
          .where((row) => row.removedAt.isNull())
          .select("requirementId")
          .all();

        const requirements =
          requirementLinks.length === 0
            ? []
            : await tx.orm.public.Requirement.where({ workspaceId })
                .where((row) => row.id.in(requirementLinks.map((link) => link.requirementId)))
                .where((row) => row.removedAt.isNull())
                .select("id", "frameworkId", "code")
                .all();

        const frameworks = await tx.orm.public.Framework.where({ workspaceId })
          .select("id", "key", "status")
          .all();

        return {
          id: control.id,
          scf_id: control.scfId,
          name: control.name,
          description: control.description,
          question: control.question,
          status: control.status,
          not_applicable_reason: control.notApplicableReason,
          owner_user_id: control.ownerUserId,
          notes: control.notes,
          state: control.state,
          evidence_status: control.evidenceStatus,
          evidence_due_at: iso(control.evidenceDueAt),
          accepted_until: iso(control.acceptedUntil),
          evidence: evidence.map((item) => ({
            id: item.id,
            code: item.code,
            name: item.name,
            frequency: item.frequency,
            status: item.status,
            valid_until: iso(item.validUntil),
            not_applicable: item.notApplicableReason !== null,
          })),
          signals: signals
            .filter((signal) => signal.outcome !== "void")
            .map((signal) => ({
              source_kind: signal.sourceKind,
              source_id: signal.sourceId,
              outcome: signal.outcome,
              severity: signal.severity,
              fix_by: iso(signal.fixBy),
              summary: signal.proofSummary,
            })),
          requirements: requirements.flatMap((requirement) => {
            const framework = frameworks.find((row) => row.id === requirement.frameworkId);

            return framework?.status === "active"
              ? [{ framework: framework.key, code: requirement.code }]
              : [];
          }),
        };
      }),

    searchScf: (actor: Actor, query: string, limit: number) =>
      read(actor, "search the catalog", async ({ tx }) => {
        const release = await tx.orm.public.ScfRelease.where({ status: "published" })
          .orderBy((row) => row.publishedAt.desc({ nulls: "last" }))
          .first();

        if (!release) return { controls: [] };

        const words = query.trim();
        const pattern = `%${words.replaceAll("%", "").replaceAll("_", "")}%`;

        const byId = await tx.orm.public.ScfControl.where({ releaseId: release.id })
          .where((row) => row.id.ilike(pattern))
          .select("id", "name", "description", "weight")
          .orderBy((row) => row.id.asc())
          .limit(limit)
          .all();

        const byName = await tx.orm.public.ScfControl.where({ releaseId: release.id })
          .where((row) => row.name.ilike(pattern))
          .select("id", "name", "description", "weight")
          .orderBy((row) => row.id.asc())
          .limit(limit)
          .all();

        const seen = new Set<string>();

        return {
          release: release.id,
          controls: [...byId, ...byName]
            .filter((row) => (seen.has(row.id) ? false : (seen.add(row.id), true)))
            .slice(0, limit)
            .map((row) => ({
              scf_id: row.id,
              name: row.name,
              weight: row.weight,
              description: row.description.slice(0, 300),
            })),
        };
      }),
  };
}
