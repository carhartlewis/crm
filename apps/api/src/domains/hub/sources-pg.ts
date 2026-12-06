import {
  type PolicyState,
  type RiskAcceptanceState,
  type RiskRegisterState,
  type ScopeCoversService,
  type SourceReaders,
  type VendorState,
  type WorkforceState,
} from "@comp/compliance/adapters";
import { isCountingCheck } from "@comp/compliance/state";
import { WORKFORCE_KINDS, type WorkforceKind } from "@comp/compliance/tasks";
import {
  isOneOf,
  PERSON_CHECK_STATUSES,
  PERSON_STATUSES,
  POLICY_STATUSES,
  REPORT_OPINIONS,
  RISK_STATUSES,
  SCOPE_COVERS_SERVICE,
  RISK_TREATMENTS,
  VENDOR_CRITICALITIES,
  VENDOR_DOCUMENT_KINDS,
  VENDOR_STATUSES,
} from "@comp/core/compliance";
import { Option, Schema } from "effect";
import { deviceSourceReaders } from "../devices/sources-pg.ts";
import type { DbTx } from "../../platform/txid.ts";
import { pentestSourceReaders } from "../pentests/sources-pg.ts";
import { linkSourceReaders } from "../vendors/vendor-findings-sources-pg.ts";

/**
 * How the API reads each source kind's rows into the state its adapter reads (spec 8.10, 9.1.6,
 * 9.3, 9.5, 9.8, 9.9). `read` returns null for a source that is gone, so its signals become `void`.
 */

/** A text column's value when it is one of its set, else the fallback. */
function oneOf<const L extends readonly string[]>(
  set: L,
  value: string | null,
  fallback: L[number],
) {
  return value !== null && isOneOf(set, value) ? value : fallback;
}

const isWorkforceKind = (value: string): value is WorkforceKind =>
  WORKFORCE_KINDS.some((kind) => kind === value);

/**
 * Policy acknowledgements as one check per person: a person holds a counting acknowledgement when
 * they acknowledged every published version, or are exempt. With no published policy there is
 * nothing to acknowledge, so nobody is in scope and the signal is void.
 */
async function acknowledgements(
  tx: DbTx,
  workspaceId: string,
  people: WorkforceState["people"],
  now: Date,
): Promise<WorkforceState | null> {
  const published = await tx.orm.public.Policy.where({ workspaceId, status: "published" })
    .select("publishedVersionId")
    .all();

  const versions = published.flatMap((policy) =>
    policy.publishedVersionId ? [policy.publishedVersionId] : [],
  );

  if (versions.length === 0) return null;

  const checks = await tx.orm.public.PersonCheck.where({
    workspaceId,
    kind: "policy_acknowledgement",
  })
    .select("id", "personId", "subjectId", "status", "validUntil")
    .all();

  const merged: WorkforceState["checks"][number][] = [];

  for (const person of people) {
    const own = checks.flatMap((check) => {
      const status = oneOf(PERSON_CHECK_STATUSES, check.status, "pending");

      return check.personId === person.id &&
        isCountingCheck({ status, validUntil: check.validUntil }, now)
        ? [{ id: check.id, subjectId: check.subjectId, status, validUntil: check.validUntil }]
        : [];
    });

    const exempt = own.find((check) => check.subjectId === null && check.status === "exempt");

    if (exempt) {
      merged.push({
        id: exempt.id,
        personId: person.id,
        status: "exempt",
        validUntil: exempt.validUntil,
      });
      continue;
    }

    const covering = versions.map((version) => own.find((check) => check.subjectId === version));

    if (covering.some((check) => check === undefined)) continue;

    const held = covering.flatMap((check) => (check ? [check] : []));

    const validUntil = held
      .flatMap((check) => (check.validUntil ? [check.validUntil] : []))
      .reduce<Date | null>((min, date) => (min === null || date < min ? date : min), null);

    merged.push({
      id: held.map((check) => check.id).toSorted()[0] ?? person.id,
      personId: person.id,
      status: "passed",
      validUntil,
    });
  }

  return { kind: "policy_acknowledgement", people, checks: merged };
}

export function pgSourceReaders(now: () => Date): SourceReaders<DbTx> {
  return {
    ...linkSourceReaders,
    pentest_run: pentestSourceReaders.pentest_run,
    device: deviceSourceReaders.device,
    workforce: {
      sources: async () => WORKFORCE_KINDS,
      read: async (tx, workspaceId, sourceId) => {
        if (!isWorkforceKind(sourceId)) return null;

        const rows = await tx.orm.public.Person.where({ workspaceId })
          .where((row) => row.archivedAt.isNull())
          .select("id", "status", "leftAt")
          .all();

        const people = rows.map((row) => ({
          id: row.id,
          status: oneOf(PERSON_STATUSES, row.status, "active"),
          leftAt: row.leftAt,
        }));

        if (sourceId === "policy_acknowledgement") {
          return (
            (await acknowledgements(tx, workspaceId, people, now())) ?? {
              kind: sourceId,
              people: [],
              checks: [],
            }
          );
        }

        const checks = await tx.orm.public.PersonCheck.where({ workspaceId, kind: sourceId })
          .select("id", "personId", "status", "validUntil")
          .all();

        return {
          kind: sourceId,
          people,
          checks: checks.map((check) => ({
            id: check.id,
            personId: check.personId,
            status: oneOf(PERSON_CHECK_STATUSES, check.status, "pending"),
            validUntil: check.validUntil,
          })),
        } satisfies WorkforceState;
      },
    },
    policy: {
      sources: async (tx, workspaceId) =>
        (await tx.orm.public.Policy.where({ workspaceId }).select("id").all()).map((row) => row.id),
      read: async (tx, workspaceId, sourceId): Promise<PolicyState | null> => {
        const policy = await tx.orm.public.Policy.where({ workspaceId, id: sourceId }).first();

        if (!policy) return null;

        const version =
          policy.status === "published" && policy.publishedVersionId
            ? await tx.orm.public.PolicyVersion.where({
                workspaceId,
                id: policy.publishedVersionId,
              }).first()
            : null;

        const links = await tx.orm.public.PolicyControl.where({ workspaceId, policyId: policy.id })
          .select("controlId", "evidenceCode")
          .all();

        const controls =
          links.length === 0
            ? []
            : await tx.orm.public.Control.where({ workspaceId })
                .where((row) => row.id.in(links.map((link) => link.controlId)))
                .select("id", "scfId")
                .all();

        const scfOf = new Map(controls.map((control) => [control.id, control.scfId]));

        return {
          policy: {
            id: policy.id,
            name: policy.name,
            status: oneOf(POLICY_STATUSES, policy.status, "draft"),
            nextReviewAt: policy.nextReviewAt,
          },
          published: version
            ? {
                versionId: version.id,
                revision: version.revision,
                approvedById: version.approvedById,
                publishedAt: version.publishedAt ?? version.createdAt,
              }
            : null,
          controls: links
            .flatMap((link) => {
              const scfControlId = scfOf.get(link.controlId);

              return scfControlId ? [{ scfControlId, evidenceCode: link.evidenceCode }] : [];
            })
            .toSorted((a, b) => a.scfControlId.localeCompare(b.scfControlId)),
        };
      },
    },
    vendor: {
      sources: async (tx, workspaceId) =>
        (await tx.orm.public.Vendor.where({ workspaceId }).select("id").all()).map((row) => row.id),
      read: async (tx, workspaceId, sourceId): Promise<VendorState | null> => {
        const vendor = await tx.orm.public.Vendor.where({ workspaceId, id: sourceId }).first();

        if (!vendor) return null;

        const documents = await tx.orm.public.VendorDocument.where({
          workspaceId,
          vendorId: vendor.id,
        }).all();

        return {
          vendor: {
            id: vendor.id,
            name: vendor.name,
            status: oneOf(VENDOR_STATUSES, vendor.status, "in_review"),
            criticality: oneOf(VENDOR_CRITICALITIES, vendor.criticality, "medium"),
            reviewDueAt: vendor.reviewDueAt,
          },
          documents: documents.map((document) => ({
            id: document.id,
            kind: oneOf(VENDOR_DOCUMENT_KINDS, document.kind, "other"),
            periodStart: document.periodStart ? new Date(document.periodStart) : null,
            periodEnd: document.periodEnd ? new Date(document.periodEnd) : null,
            validUntil: document.validUntil,
            opinion: document.opinion ? oneOf(REPORT_OPINIONS, document.opinion, "adverse") : null,
            scopeCoversService:
              document.scopeCoversService !== null &&
              isOneOf(SCOPE_COVERS_SERVICE, document.scopeCoversService)
                ? document.scopeCoversService
                : scopeOf(document.extracted),
          })),
        };
      },
    },
    risk_register: {
      sources: async (_tx, workspaceId) => [workspaceId],
      read: async (tx, workspaceId, sourceId): Promise<RiskRegisterState | null> => {
        if (sourceId !== workspaceId) return null;

        const risks = await tx.orm.public.Risk.where({ workspaceId })
          .where((row) => row.archivedAt.isNull())
          .select("id", "title", "status", "ownerUserId", "treatment", "reviewDueAt")
          .all();

        return {
          workspaceId,
          risks: risks.map((risk) => ({
            id: risk.id,
            title: risk.title,
            ownerUserId: risk.ownerUserId,
            reviewDueAt: risk.reviewDueAt,
            status: oneOf(RISK_STATUSES, risk.status, "open"),
            treatment: oneOf(RISK_TREATMENTS, risk.treatment, "undecided"),
          })),
        };
      },
    },
    risk_acceptance: {
      sources: async (tx, workspaceId) =>
        (await tx.orm.public.RiskAcceptance.where({ workspaceId }).select("id").all()).map(
          (row) => row.id,
        ),
      read: async (tx, workspaceId, sourceId): Promise<RiskAcceptanceState | null> => {
        const acceptance = await tx.orm.public.RiskAcceptance.where({
          workspaceId,
          id: sourceId,
        }).first();

        if (!acceptance) return null;

        const risk = await tx.orm.public.Risk.where({ workspaceId, id: acceptance.riskId }).first();

        if (!risk) return null;

        return {
          acceptance: {
            id: acceptance.id,
            riskId: acceptance.riskId,
            acceptedById: acceptance.acceptedById,
            note: acceptance.note,
            expiresAt: acceptance.expiresAt,
            revokedAt: acceptance.revokedAt,
          },
          risk: { id: risk.id, title: risk.title },
        };
      },
    },
  };
}

const decodeScope = Schema.decodeUnknownOption(
  Schema.Struct({ scopeCoversService: Schema.Literals(["yes", "no", "unknown"]) }),
);

/** `scopeCoversService` from the report read, for documents read before the column. */
const scopeOf = (extracted: Parameters<typeof decodeScope>[0]): ScopeCoversService | null =>
  Option.match(decodeScope(extracted), {
    onNone: () => null,
    onSome: (value) => value.scopeCoversService,
  });
