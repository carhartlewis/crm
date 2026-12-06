import type { VENDOR_CHANGES } from "@comp/core/events";
import { ID_PREFIXES } from "@comp/core/ids";
import { VENDOR_FIELDS } from "@comp/core/records";
import {
  invalid,
  notFound,
  parseTime,
  requiredValue,
  requireId,
  requireManager,
} from "../compliance/context.ts";
import {
  type ComplianceDeps,
  complianceRead,
  complianceWrite,
  requireMember,
} from "../compliance/context-pg.ts";
import { decodeComplianceFile, fileKey, sha256Hex } from "../compliance/files.ts";
import type { DbTx } from "../../platform/txid.ts";
import type { VendorsStoreService } from "./vendors-store.ts";
import { dataShared, integrationOfDomain, riskScore, vendorDomain } from "./vendors-rules.ts";

/** The Postgres adapter of `VendorsStore`: each call is one compliance transaction. */

type VendorChange = (typeof VENDOR_CHANGES)[number];

/** The integration of a vendor's domain in a workspace, with its custom connectors. */
async function workspaceIntegration(tx: DbTx, workspaceId: string, domain: string | null) {
  if (!domain) return null;

  const connectors = await tx.orm.public.CustomConnector.where({ workspaceId })
    .select("key", "mcpUrl")
    .all();

  return integrationOfDomain(domain, connectors);
}

export function pgVendorsStore(deps: ComplianceDeps): VendorsStoreService {
  const write = complianceWrite(deps);
  const read = complianceRead(deps);

  return {
    create: (actor, input) =>
      write(actor, "add vendor", async ({ tx, caller, event }) => {
        const { workspaceId } = caller;
        const id = requireId(ID_PREFIXES.vendor, input.id, "vendor");
        const known = await tx.orm.public.Vendor.where({ id }).first();

        if (known) {
          if (known.workspaceId !== workspaceId) throw invalid("That vendor id is taken.");

          return null;
        }

        const domain = vendorDomain(input.domain) ?? null;

        await tx.orm.public.Vendor.create({
          id,
          workspaceId,
          name: requiredValue(VENDOR_FIELDS.name, input.name),
          domain,
          integration: await workspaceIntegration(tx, workspaceId, domain),
          criticality: input.criticality ?? "medium",
          status: "in_review",
          ownerUserId: await requireMember(tx, workspaceId, input.owner_user_id ?? caller.userId),
          dataShared: dataShared(input.data_shared ?? []),
          isSubprocessor: input.is_subprocessor ?? false,
        });

        await event({ type: "vendor.created", subjectId: id, payload: {} });

        return domain ? { workspaceId, vendorId: id } : null;
      }),

    update: (actor, id, input) =>
      write(actor, "update vendor", async ({ tx, caller, now, event }) => {
        const { workspaceId } = caller;
        const vendor = await tx.orm.public.Vendor.where({ workspaceId, id }).first();

        if (!vendor) throw notFound("vendor");

        if (input.archived !== undefined) requireManager(caller, "archive vendors");

        if (input.status === "archived") throw invalid("Archive a vendor with archived.");

        // Restoring is archiving undone, so it is for owners and admins too (spec 12).
        if (
          vendor.status === "archived" &&
          input.status !== undefined &&
          input.archived !== false
        ) {
          throw invalid("Restore an archived vendor with archived.");
        }

        const domain =
          input.domain === undefined ? vendor.domain : (vendorDomain(input.domain) ?? null);

        const integration =
          domain === vendor.domain
            ? vendor.integration
            : await workspaceIntegration(tx, workspaceId, domain);

        const status: string =
          input.archived === true
            ? "archived"
            : input.archived === false && vendor.status === "archived"
              ? "in_review"
              : (input.status ?? vendor.status);

        const ownerUserId =
          input.owner_user_id === undefined
            ? vendor.ownerUserId
            : await requireMember(tx, workspaceId, input.owner_user_id);

        const criticality = input.criticality ?? vendor.criticality;

        const reviewDueAt =
          input.review_due_at === undefined
            ? vendor.reviewDueAt
            : (parseTime(input.review_due_at, "The review date") ?? null);

        await tx.orm.public.Vendor.where({ id }).update({
          name:
            input.name === undefined ? vendor.name : requiredValue(VENDOR_FIELDS.name, input.name),
          domain,
          // A new domain needs a new logo; the old one would show the wrong vendor.
          logo: domain === vendor.domain ? vendor.logo : null,
          integration,
          criticality,
          status,
          ownerUserId,
          dataShared:
            input.data_shared === undefined ? vendor.dataShared : dataShared(input.data_shared),
          isSubprocessor: input.is_subprocessor ?? vendor.isSubprocessor,
          inherentScore:
            input.inherent_score === undefined
              ? vendor.inherentScore
              : (riskScore(input.inherent_score, "The inherent score") ?? null),
          residualScore:
            input.residual_score === undefined
              ? vendor.residualScore
              : (riskScore(input.residual_score, "The residual score") ?? null),
          reviewDueAt,
          updatedAt: now,
        });

        const logo =
          domain !== null && domain !== vendor.domain ? { workspaceId, vendorId: id } : null;

        if (status === "archived" && vendor.status !== "archived") {
          await event({ type: "vendor.archived", subjectId: id, payload: {} });

          return logo;
        }

        // The change that matters most, when one field did.
        const change: VendorChange =
          status !== vendor.status
            ? "status"
            : ownerUserId !== vendor.ownerUserId
              ? "owner"
              : criticality !== vendor.criticality
                ? "criticality"
                : (reviewDueAt?.getTime() ?? null) !== (vendor.reviewDueAt?.getTime() ?? null)
                  ? "review"
                  : domain !== vendor.domain
                    ? "domain"
                    : integration !== vendor.integration
                      ? "integration"
                      : "details";

        await event({ type: "vendor.updated", subjectId: id, payload: { change } });

        return logo;
      }),

    uploadDocument: (actor, vendorId, input) => {
      const file = decodeComplianceFile(input.file);

      return write(actor, "upload vendor document", async ({ tx, caller, event }) => {
        const { workspaceId } = caller;
        const id = requireId(ID_PREFIXES.vendor_document, input.id, "document");

        if (!file.ok) throw invalid(file.message);

        const known = await tx.orm.public.VendorDocument.where({ id }).first();

        if (known) {
          if (known.workspaceId !== workspaceId || known.vendorId !== vendorId) {
            throw invalid("That document id is taken.");
          }

          return;
        }

        const vendor = await tx.orm.public.Vendor.where({ workspaceId, id: vendorId }).first();

        if (!vendor) throw notFound("vendor");

        const key = fileKey(workspaceId, "vendor-documents", id);

        await deps.files.put(key, file.file);

        await tx.orm.public.VendorDocument.create({
          id,
          workspaceId,
          vendorId,
          kind: input.kind,
          fileKey: key,
          sha256: sha256Hex(file.file.bytes),
          status: "uploaded",
          createdById: caller.userId,
        });

        // `vendor-reports` reads the report and fills its fields (spec 9.3).
        await event({
          type: "vendor_document.added",
          subjectId: id,
          payload: { kind: input.kind },
        });
      });
    },

    documentFile: (actor, id) =>
      read(actor, "read vendor document", async ({ tx, caller }) => {
        const document = await tx.orm.public.VendorDocument.where({
          workspaceId: caller.workspaceId,
          id,
        }).first();

        if (!document) throw notFound("document");

        const file = await deps.files.read(document.fileKey);

        if (!file) throw notFound("document");

        return file;
      }),

    decideRequirement: (actor, id, status) =>
      write(actor, "decide customer requirement", async ({ tx, caller, now, event }) => {
        const requirement = await tx.orm.public.VendorRequirement.where({
          workspaceId: caller.workspaceId,
          id,
        }).first();

        if (!requirement) throw notFound("customer requirement");

        if (requirement.status === status) return;

        await tx.orm.public.VendorRequirement.where({ id }).update({
          status,
          decidedById: status === "open" ? null : caller.userId,
          decidedAt: status === "open" ? null : now,
        });

        // The requirement's signal and its task follow the decision (spec 9.3, 8.4.1).
        await event({ type: "vendor_requirement.decided", subjectId: id, payload: { status } });
      }),
  };
}
