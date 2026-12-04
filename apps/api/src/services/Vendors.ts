import {
  type VendorCriticality,
  type VendorDocumentKind,
  type VendorRequirementStatus,
  type VendorStatus,
} from "@comp/core/compliance";
import { VENDOR_CHANGES } from "@comp/core/events";
import { ID_PREFIXES } from "@comp/core/ids";
import { VENDOR_FIELDS } from "@comp/core/records";
import { integrations } from "@comp/integrations";
import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "./compliance/ComplianceKit.ts";
import {
  type ComplianceDeps,
  type ComplianceError,
  complianceRead,
  complianceWrite,
  fieldValue,
  invalid,
  notFound,
  parseTime,
  requiredValue,
  requireId,
  requireManager,
  requireMember,
  txidOf,
} from "./compliance/context.ts";
import { decodeComplianceFile, fileKey, sha256Hex, type StoredFile } from "./compliance/files.ts";
import { Images } from "./Images.ts";
import type { Actor } from "./record-writes.ts";
import type { DbTx } from "./txid.ts";
import { backfillVendorLogos, ensureVendorLogo, pgVendorLogoStore } from "./vendor-logos.ts";

/**
 * Vendors (spec 4.7, 9.1.2, 9.3, 12). Any member adds and edits vendors and uploads their
 * reports; owners and admins archive. A vendor's `integration` comes from its domain when the
 * catalog or a custom connector has an entry for it, and the vendor connects through
 * `Connections`. An upload records `vendor_document.added`, and `vendor-reports` reads the report.
 * A vendor given a domain gets its logo after the write commits (`vendor-logos.ts`).
 */

export interface CreateVendorInput {
  readonly id: string;
  readonly name: string;
  readonly domain?: string | null | undefined;
  readonly criticality?: VendorCriticality | undefined;
  readonly owner_user_id?: string | null | undefined;
  readonly data_shared?: readonly string[] | undefined;
  readonly is_subprocessor?: boolean | undefined;
}

export interface UpdateVendorInput {
  readonly name?: string | undefined;
  readonly domain?: string | null | undefined;
  readonly criticality?: VendorCriticality | undefined;
  readonly status?: VendorStatus | undefined;
  readonly owner_user_id?: string | null | undefined;
  readonly data_shared?: readonly string[] | undefined;
  readonly is_subprocessor?: boolean | undefined;
  readonly inherent_score?: number | null | undefined;
  readonly residual_score?: number | null | undefined;
  readonly review_due_at?: string | null | undefined;
  readonly archived?: boolean | undefined;
}

type Written = Effect.Effect<{ readonly txid: number }, ComplianceError>;

export interface VendorsService {
  readonly create: (actor: Actor, input: CreateVendorInput) => Written;
  readonly update: (actor: Actor, id: string, input: UpdateVendorInput) => Written;
  readonly uploadDocument: (
    actor: Actor,
    vendorId: string,
    input: {
      readonly id: string;
      readonly kind: VendorDocumentKind;
      readonly file: { readonly filename: string; readonly data: string };
    },
  ) => Written;
  readonly documentFile: (actor: Actor, id: string) => Effect.Effect<StoredFile, ComplianceError>;
  readonly decideRequirement: (
    actor: Actor,
    id: string,
    status: VendorRequirementStatus,
  ) => Written;
}

/** A vendor's domain as a bare host (`acme.com`), or a refusal; null clears it. */
export function vendorDomain(value: string | null | undefined) {
  return fieldValue(VENDOR_FIELDS.domain, value);
}

/** A workspace custom connector as the vendor link reads it. */
export interface ConnectorDomain {
  readonly key: string;
  readonly mcpUrl: string;
}

/** A custom connector's domain: the host of its MCP URL, without `www.`. */
const connectorDomain = (mcpUrl: string) =>
  URL.canParse(mcpUrl) ? new URL(mcpUrl).hostname.replace(/^www\./, "") : null;

/**
 * The integration of a vendor's domain (9.1.2): the catalog entry whose domain equals it, such as
 * `granola` for granola.ai, else the workspace custom connector whose domain equals it; null when
 * there is none.
 */
export function integrationOfDomain(domain: string | null, connectors: readonly ConnectorDomain[]) {
  if (!domain) return null;

  return (
    integrations.find((entry) => entry.domain === domain)?.id ??
    connectors.find((connector) => connectorDomain(connector.mcpUrl) === domain)?.key ??
    null
  );
}

/** The integration of a vendor's domain in a workspace, with its custom connectors. */
async function workspaceIntegration(tx: DbTx, workspaceId: string, domain: string | null) {
  if (!domain) return null;

  const connectors = await tx.orm.public.CustomConnector.where({ workspaceId })
    .select("key", "mcpUrl")
    .all();

  return integrationOfDomain(domain, connectors);
}

const SCORE = (value: number | null | undefined, field: string) => {
  if (value === undefined || value === null) return value;

  if (!Number.isInteger(value) || value < 1 || value > 25) throw invalid(`${field} is 1 to 25.`);

  return value;
};

const dataShared = (values: readonly string[]) => {
  const codes = [
    ...new Set(values.flatMap((value) => (value.trim() === "" ? [] : [value.trim()]))),
  ];

  if (codes.some((code) => code.length > 60) || codes.length > 50) {
    throw invalid("List at most 50 kinds of data shared.");
  }

  return codes;
};

type VendorChange = (typeof VENDOR_CHANGES)[number];

/** Work that follows a committed vendor write, off the request path. */
export interface VendorEvents {
  /** A vendor got a domain, or a new one: copy its logo (`vendor-logos.ts`). */
  readonly domainSet?: (workspaceId: string, vendorId: string) => void;
}

export function makeVendors(deps: ComplianceDeps, events: VendorEvents = {}): VendorsService {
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

        return domain ? { workspaceId, id } : null;
      }).pipe(
        Effect.tap(({ result }) =>
          Effect.sync(() => {
            if (result) events.domainSet?.(result.workspaceId, result.id);
          }),
        ),
        Effect.map(txidOf),
      ),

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
              : (SCORE(input.inherent_score, "The inherent score") ?? null),
          residualScore:
            input.residual_score === undefined
              ? vendor.residualScore
              : (SCORE(input.residual_score, "The residual score") ?? null),
          reviewDueAt,
          updatedAt: now,
        });

        const copyLogo = domain !== null && domain !== vendor.domain;

        if (status === "archived" && vendor.status !== "archived") {
          await event({ type: "vendor.archived", subjectId: id, payload: {} });

          return { workspaceId, copyLogo };
        }

        // The change that matters most, when one field did.
        const change: VendorChange | undefined =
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

        return { workspaceId, copyLogo };
      }).pipe(
        Effect.tap(({ result }) =>
          Effect.sync(() => {
            if (result.copyLogo) events.domainSet?.(result.workspaceId, id);
          }),
        ),
        Effect.map(txidOf),
      ),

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
      }).pipe(Effect.map(txidOf));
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
      }).pipe(Effect.map(txidOf)),
  };
}

export class Vendors extends Context.Service<Vendors, VendorsService>()(
  "@comp/api/services/Vendors",
) {
  static readonly layer = Layer.effect(
    Vendors,
    Effect.gen(function* () {
      const kit = yield* ComplianceKit;
      const images = yield* Images;
      const logos = { store: pgVendorLogoStore(kit.db), logo: images.logo };

      // Once at start: vendors with a domain and no logo (made before logos were copied).
      void backfillVendorLogos(logos);

      return makeVendors(kit, {
        domainSet: (workspaceId, vendorId) => void ensureVendorLogo(logos, workspaceId, vendorId),
      });
    }),
  ).pipe(Layer.provide([ComplianceKit.layer, Images.layer]));
}
