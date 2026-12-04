import { storedPolicyFacts } from "@comp/compliance/policy-facts";
import { controlCredit, requirementScore } from "@comp/compliance/score";
import { isTaskKindRef, itemsOfValue, type TaskItem } from "@comp/compliance/tasks";
import {
  CONTROL_EVIDENCE_STATUSES,
  CONTROL_STATUSES,
  isHubProducer,
  isOneOf,
  POLICY_FACTS,
  RELATIONSHIPS,
} from "@comp/core/compliance";
import { supportedFrameworks } from "../Compliance.ts";
import { frameworkScoreIn } from "../hub/writers/score.ts";
import type { Actor } from "../record-writes.ts";
import type { DbTx } from "../txid.ts";
import { type ComplianceDeps, complianceRead, notFound } from "./context.ts";

/**
 * The reads the agent's `comp__` tools answer with (spec 11): small, definite rows, with times
 * as ISO strings. Scores come from the same `@comp/compliance/score` functions as the browser.
 */

const iso = (date: Date | null) => (date ? date.toISOString() : null);

type TaskRow = {
  readonly id: string;
  readonly title: string;
  readonly description: string | null;
  readonly status: string;
  readonly priority: string;
  readonly assigneeUserId: string | null;
  readonly dueAt: Date | null;
  readonly producer: string;
  readonly closesWhen: string | null;
  readonly controlId: string | null;
  readonly personId: string | null;
  readonly policyId: string | null;
  readonly vendorId: string | null;
  readonly riskId: string | null;
  readonly evidenceId: string | null;
  readonly items: unknown;
};

const isOpenTask = (row: { readonly status: string }) =>
  row.status === "open" || row.status === "in_progress";

/** A task as `list_tasks` returns it; `items` are a hub task's open records, by due date. */
interface TaskOut {
  readonly id: string;
  readonly title: string;
  readonly description: string | null;
  readonly status: string;
  readonly priority: string;
  readonly assignee_user_id: string | null;
  readonly due_at: string | null;
  readonly producer: string;
  readonly closes_when: string | null;
  readonly control_id: string | null;
  readonly person_id: string | null;
  readonly policy_id: string | null;
  readonly vendor_id: string | null;
  readonly risk_id: string | null;
  readonly evidence_id: string | null;
  readonly items: readonly TaskItem[];
}

function taskOut(row: TaskRow): TaskOut {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    assignee_user_id: row.assigneeUserId,
    due_at: iso(row.dueAt),
    producer: row.producer,
    closes_when: row.closesWhen,
    control_id: row.controlId,
    person_id: row.personId,
    policy_id: row.policyId,
    vendor_id: row.vendorId,
    risk_id: row.riskId,
    evidence_id: row.evidenceId,
    items: itemsOfValue(row.items),
  };
}

export interface ControlFilter {
  readonly framework?: string | undefined;
  readonly state?: string | undefined;
  readonly ownerUserId?: string | undefined;
  readonly domain?: string | undefined;
  readonly limit?: number | undefined;
}

/** A framework of the workspace by id or key. */
async function frameworkOf(tx: DbTx, workspaceId: string, idOrKey: string) {
  return (
    (await tx.orm.public.Framework.where({ workspaceId, id: idOrKey }).first()) ??
    (await tx.orm.public.Framework.where({ workspaceId, key: idOrKey }).first())
  );
}

/** The scored requirements that fall shortest, lowest share first. */
async function weakest(tx: DbTx, workspaceId: string, frameworkId: string, limit: number) {
  const requirements = await tx.orm.public.Requirement.where({
    workspaceId,
    frameworkId,
    scored: true,
    mapped: true,
  })
    .select("id", "code", "name")
    .all();

  const ids = requirements.map((requirement) => requirement.id);

  const links =
    ids.length === 0
      ? []
      : await tx.orm.public.RequirementControl.where({ workspaceId })
          .where((row) => row.requirementId.in(ids))
          .select("requirementId", "controlId", "relationship", "strength")
          .all();

  const controlIds = [...new Set(links.map((link) => link.controlId))];

  const controls =
    controlIds.length === 0
      ? []
      : await tx.orm.public.Control.where({ workspaceId })
          .where((row) => row.id.in(controlIds))
          .select("id", "scfId", "status", "evidenceStatus", "blockingSignals", "weight")
          .all();

  const byId = new Map(controls.map((control) => [control.id, control]));

  return requirements
    .flatMap((requirement) => {
      const own = links.filter((link) => link.requirementId === requirement.id);

      const result = requirementScore(
        own.flatMap((link) => {
          const control = byId.get(link.controlId);

          if (!control || !isOneOf(RELATIONSHIPS, link.relationship)) return [];

          return [
            {
              relationship: link.relationship,
              strength: link.strength,
              weight: control.weight,
              credit: controlCredit({
                status: isOneOf(CONTROL_STATUSES, control.status) ? control.status : "not_started",
                evidenceStatus: isOneOf(CONTROL_EVIDENCE_STATUSES, control.evidenceStatus)
                  ? control.evidenceStatus
                  : "none",
                blockingSignals: control.blockingSignals,
              }),
            },
          ];
        }),
      );

      if (result.score === null || result.met) return [];

      return [
        {
          id: requirement.id,
          code: requirement.code,
          name: requirement.name,
          share: Math.round(result.score * 1000) / 1000,
          controls: own.flatMap((link) => {
            const control = byId.get(link.controlId);

            return control && control.status !== "implemented" && control.status !== "inherited"
              ? [{ id: control.id, scf_id: control.scfId, status: control.status }]
              : [];
          }),
        },
      ];
    })
    .toSorted((a, b) => a.share - b.share || a.code.localeCompare(b.code))
    .slice(0, limit);
}

export function makeComplianceReads(deps: ComplianceDeps) {
  const read = complianceRead(deps);

  return {
    frameworks: (actor: Actor) =>
      read(actor, "list frameworks", async ({ tx, caller }) => {
        const rows = await tx.orm.public.Framework.where({ workspaceId: caller.workspaceId })
          .orderBy((row) => row.sort.asc())
          .all();

        const adopted = [];

        for (const row of rows) {
          const score =
            row.status === "active"
              ? // oxlint-disable-next-line no-await-in-loop -- a few frameworks, one after another.
                await frameworkScoreIn(tx, caller.workspaceId, row.id)
              : null;

          adopted.push({
            id: row.id,
            key: row.key,
            name: row.name,
            status: row.status,
            profiles: row.profiles,
            percent: score?.percent ?? null,
            met: score?.met ?? null,
            scored: score?.scored ?? null,
          });
        }

        return { adopted, supported: supportedFrameworks() };
      }),

    frameworkScore: (actor: Actor, idOrKey: string) =>
      read(actor, "framework score", async ({ tx, caller }) => {
        const framework = await frameworkOf(tx, caller.workspaceId, idOrKey);

        if (!framework) throw notFound("framework");

        const score = await frameworkScoreIn(tx, caller.workspaceId, framework.id);

        return {
          id: framework.id,
          key: framework.key,
          name: framework.name,
          percent: score.percent,
          met: score.met,
          scored: score.scored,
          weakest: await weakest(tx, caller.workspaceId, framework.id, 10),
        };
      }),

    controls: (actor: Actor, filter: ControlFilter) =>
      read(actor, "list controls", async ({ tx, caller }) => {
        const { workspaceId } = caller;
        let ids: Set<string> | null = null;

        if (filter.framework) {
          const framework = await frameworkOf(tx, workspaceId, filter.framework);

          if (!framework) throw notFound("framework");

          const requirements = await tx.orm.public.Requirement.where({
            workspaceId,
            frameworkId: framework.id,
          })
            .select("id")
            .all();

          const links =
            requirements.length === 0
              ? []
              : await tx.orm.public.RequirementControl.where({ workspaceId })
                  .where((row) =>
                    row.requirementId.in(requirements.map((requirement) => requirement.id)),
                  )
                  .select("controlId")
                  .all();

          ids = new Set(links.map((link) => link.controlId));
        }

        const rows = await tx.orm.public.Control.where({ workspaceId, inScope: true })
          .select(
            "id",
            "scfId",
            "name",
            "domainCode",
            "status",
            "state",
            "evidenceStatus",
            "ownerUserId",
            "openSignals",
            "blockingSignals",
            "weight",
          )
          .orderBy((row) => row.scfId.asc())
          .all();

        const chosen = ids;

        return {
          controls: rows
            .filter(
              (row) =>
                (chosen === null || chosen.has(row.id)) &&
                (!filter.state || row.state === filter.state) &&
                (!filter.ownerUserId || row.ownerUserId === filter.ownerUserId) &&
                (!filter.domain || row.domainCode === filter.domain.toUpperCase()),
            )
            .slice(0, filter.limit ?? 100)
            .map((row) => ({
              id: row.id,
              scf_id: row.scfId,
              name: row.name,
              domain: row.domainCode,
              status: row.status,
              state: row.state,
              evidence_status: row.evidenceStatus,
              owner_user_id: row.ownerUserId,
              open_signals: row.openSignals,
              blocking_signals: row.blockingSignals,
              weight: row.weight,
            })),
        };
      }),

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

        // What the catalog says each request item must show, for a list cut to a few domains.
        const releaseId = controls[0]?.releaseId;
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
        const control = await tx.orm.public.Control.where({ workspaceId: caller.workspaceId })
          .select("releaseId")
          .first();

        if (!control) return new Map<string, string>();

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

        const requirementLinks = await tx.orm.public.RequirementControl.where({
          workspaceId,
          controlId: control.id,
        })
          .select("requirementId")
          .all();

        const requirements =
          requirementLinks.length === 0
            ? []
            : await tx.orm.public.Requirement.where({ workspaceId })
                .where((row) => row.id.in(requirementLinks.map((link) => link.requirementId)))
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

    tasks: (
      actor: Actor,
      filter: {
        readonly status?: string | undefined;
        readonly assignee?: string | undefined;
        readonly limit?: number | undefined;
      },
    ) =>
      read(actor, "list tasks", async ({ tx, caller }) => {
        const rows = await tx.orm.public.Task.where({ workspaceId: caller.workspaceId })
          .where((row) => row.archivedAt.isNull())
          .orderBy((row) => row.createdAt.desc())
          .all();

        // A hub task is one per kind of work with its open records as `items` (ADR 0059); the
        // per-record tasks from before it are left out.
        return {
          tasks: rows
            .filter((row) => !isHubProducer(row.producer) || isTaskKindRef(row.subjectRef))
            .filter(
              (row) =>
                (filter.status ? row.status === filter.status : isOpenTask(row)) &&
                (!filter.assignee ||
                  row.assigneeUserId === filter.assignee ||
                  itemsOfValue(row.items).some(
                    (item) => item.assignee_user_id === filter.assignee,
                  )),
            )
            .slice(0, filter.limit ?? 100)
            .map(taskOut),
        };
      }),

    people: (
      actor: Actor,
      filter: {
        readonly id?: string | undefined;
        readonly status?: string | undefined;
        readonly limit?: number | undefined;
      },
    ) =>
      read(actor, "list people", async ({ tx, caller }) => {
        const rows = await tx.orm.public.Person.where({ workspaceId: caller.workspaceId })
          .where((row) => row.archivedAt.isNull())
          .orderBy((row) => row.name.asc())
          .all();

        const checks = await tx.orm.public.PersonCheck.where({ workspaceId: caller.workspaceId })
          .select("personId", "kind", "status", "validUntil")
          .all();

        return {
          people: rows
            .filter((row) => !filter.id || row.id === filter.id)
            .filter((row) => !filter.status || row.status === filter.status)
            .slice(0, filter.limit ?? 200)
            .map((row) => ({
              id: row.id,
              name: row.name,
              email: row.email,
              title: row.title,
              department: row.department,
              status: row.status,
              employment: row.employment,
              user_id: row.userId,
              manager_person_id: row.managerPersonId,
              started_at: iso(row.startedAt),
              left_at: iso(row.leftAt),
              checks: checks
                .filter((check) => check.personId === row.id)
                .map((check) => ({
                  kind: check.kind,
                  status: check.status,
                  valid_until: iso(check.validUntil),
                })),
            })),
        };
      }),

    policies: (actor: Actor) =>
      read(actor, "list policies", async ({ tx, caller }) => {
        const rows = await tx.orm.public.Policy.where({ workspaceId: caller.workspaceId })
          .orderBy((row) => row.name.asc())
          .all();

        return {
          policies: rows.map((row) => ({
            id: row.id,
            name: row.name,
            status: row.status,
            owner_user_id: row.ownerUserId,
            approver_user_id: row.approverUserId,
            review_frequency: row.reviewFrequency,
            next_review_at: iso(row.nextReviewAt),
            published_version_id: row.publishedVersionId,
          })),
        };
      }),

    policy: (actor: Actor, id: string) =>
      read(actor, "read policy", async ({ tx, caller }) => {
        const { workspaceId } = caller;
        const policy = await tx.orm.public.Policy.where({ workspaceId, id }).first();

        if (!policy) throw notFound("policy");

        const versions = await tx.orm.public.PolicyVersion.where({ workspaceId, policyId: id })
          .select("id", "revision", "status", "source", "driftFact", "publishedAt", "body")
          .orderBy((row) => row.revision.desc())
          .all();

        const published = versions.find((version) => version.id === policy.publishedVersionId);

        const latest =
          versions.find((version) => ["draft", "approved", "published"].includes(version.status)) ??
          versions[0];

        const copy = await tx.orm.public.PolicyWorkingCopy.where({
          policyId: id,
          base: latest?.id ?? "new",
        }).first();

        const links = await tx.orm.public.PolicyControl.where({ workspaceId, policyId: id }).all();

        const controls =
          links.length === 0
            ? []
            : await tx.orm.public.Control.where({ workspaceId })
                .where((row) => row.id.in(links.map((link) => link.controlId)))
                .select("id", "scfId")
                .all();

        return {
          id: policy.id,
          name: policy.name,
          description: policy.description,
          status: policy.status,
          owner_user_id: policy.ownerUserId,
          approver_user_id: policy.approverUserId,
          review_frequency: policy.reviewFrequency,
          next_review_at: iso(policy.nextReviewAt),
          facts: storedPolicyFacts(policy.facts),
          working_text: copy?.body ?? latest?.body ?? "",
          classification: policy.classification,
          audience: policy.audience,
          published: published
            ? {
                id: published.id,
                revision: published.revision,
                published_at: iso(published.publishedAt),
                body: published.body,
              }
            : null,
          versions: versions.map((version) => ({
            id: version.id,
            revision: version.revision,
            status: version.status,
            source: version.source,
            drift_fact:
              version.driftFact !== null && isOneOf(POLICY_FACTS, version.driftFact)
                ? version.driftFact
                : null,
          })),
          controls: links.map((link) => ({
            control_id: link.controlId,
            scf_id: controls.find((control) => control.id === link.controlId)?.scfId ?? null,
            evidence_code: link.evidenceCode,
          })),
        };
      }),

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

export type ComplianceReads = ReturnType<typeof makeComplianceReads>;
