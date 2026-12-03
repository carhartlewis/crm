import {
  customerRequirementRef,
  planCustomerRequirement,
  planReconnect,
  type TaskOp,
} from "@comp/compliance/tasks";
import { CONNECTION_STATUSES, isOneOf, VENDOR_REQUIREMENT_STATUSES } from "@comp/core/compliance";
import type { HubEvent } from "@comp/core/events";
import { integrationById } from "@comp/integrations";
import { workspaceOwner } from "./compliance/context.ts";
import type { DbTx } from "./txid.ts";

/**
 * The task facts of the phase 2 rules (8.4.1) over current rows, for the `tasks` listener:
 * Reconnect (vendor adapter), Customer requirement (vendor_requirement adapter), and what the
 * Fail signal rule shows for a finding. The planners are the pure ones of `@comp/compliance/tasks`.
 */

/** The Reconnect rule for one connection: open while it needs a reconnect, else closed. */
export async function reconnectTaskOps(
  tx: DbTx,
  workspaceId: string,
  connectionId: string,
): Promise<readonly TaskOp[]> {
  const connection = await tx.orm.public.Connection.where({ workspaceId, id: connectionId })
    .select("vendorId", "integration", "status", "userId", "updatedAt")
    .first();

  if (!connection) {
    return planReconnect({
      connectionId,
      connection: null,
      vendorOwnerUserId: null,
      workspaceOwnerUserId: null,
    });
  }

  const vendor = await tx.orm.public.Vendor.where({ workspaceId, id: connection.vendorId })
    .select("name", "ownerUserId")
    .first();

  return planReconnect({
    connectionId,
    connection: {
      vendorId: connection.vendorId,
      vendorName:
        vendor?.name ?? integrationById(connection.integration)?.name ?? connection.integration,
      status: isOneOf(CONNECTION_STATUSES, connection.status) ? connection.status : "active",
      userId: connection.userId,
      updatedAt: connection.updatedAt,
    },
    vendorOwnerUserId: vendor?.ownerUserId ?? null,
    workspaceOwnerUserId: await workspaceOwner(tx, workspaceId),
  });
}

/** The connection a `vendor.connected`, `.disconnected` or `.connection_lost` event names. */
export function connectionOfEvent(event: HubEvent) {
  switch (event.type) {
    case "vendor.connected":
    case "vendor.disconnected":
    case "vendor.connection_lost":
      return event.payload.connectionId;
    default:
      return null;
  }
}

/** The Customer requirement rule for one requirement. */
export async function requirementTaskOps(
  tx: DbTx,
  workspaceId: string,
  requirementId: string,
): Promise<readonly TaskOp[]> {
  const requirement = await tx.orm.public.VendorRequirement.where({
    workspaceId,
    id: requirementId,
  }).first();

  const vendor = requirement
    ? await tx.orm.public.Vendor.where({ workspaceId, id: requirement.vendorId })
        .select("name", "ownerUserId", "status")
        .first()
    : null;

  if (!requirement || !vendor || vendor.status === "archived") {
    return [
      {
        op: "close",
        rule: "customer_requirement",
        subjectRef: customerRequirementRef(requirementId),
      },
    ];
  }

  const links = await tx.orm.public.SourceControlLink.where({
    workspaceId,
    sourceKind: "vendor_requirement",
    sourceId: requirementId,
  })
    .where((row) => row.removedAt.isNull())
    .select("scfControlId")
    .all();

  const control =
    links.length === 0
      ? null
      : await tx.orm.public.Control.where({ workspaceId, inScope: true })
          .where((row) => row.scfId.in(links.map((link) => link.scfControlId)))
          .select("id", "ownerUserId")
          .orderBy([(row) => row.weight.desc(), (row) => row.id.asc()])
          .first();

  return planCustomerRequirement({
    requirementId,
    requirement: {
      text: requirement.text,
      status: isOneOf(VENDOR_REQUIREMENT_STATUSES, requirement.status)
        ? requirement.status
        : "open",
      vendorId: requirement.vendorId,
      vendorName: vendor.name,
      createdAt: requirement.createdAt,
    },
    control: control ?? null,
    vendorOwnerUserId: vendor.ownerUserId,
    workspaceOwnerUserId: await workspaceOwner(tx, workspaceId),
  });
}

/** The Customer requirement rule for every requirement read from a report. */
export async function documentRequirementTaskOps(
  tx: DbTx,
  workspaceId: string,
  documentId: string,
): Promise<readonly TaskOp[]> {
  const rows = await tx.orm.public.VendorRequirement.where({
    workspaceId,
    vendorDocumentId: documentId,
  })
    .select("id")
    .all();

  const ops: TaskOp[] = [];

  for (const row of rows) {
    // oxlint-disable-next-line no-await-in-loop -- reads, one requirement after another.
    ops.push(...(await requirementTaskOps(tx, workspaceId, row.id)));
  }

  return ops;
}

/**
 * What the Fail signal rule shows for a finding: "Fix <check title> on <resource>", owned by the
 * vendor owner when no linked control has one.
 */
export async function findingSourceFacts(tx: DbTx, workspaceId: string, findingId: string) {
  const finding = await tx.orm.public.VendorFinding.where({ workspaceId, id: findingId })
    .select("checkTitle", "resourceId", "vendorId")
    .first();

  if (!finding) return { title: "a vendor finding", ownerUserId: null };

  const vendor = await tx.orm.public.Vendor.where({ workspaceId, id: finding.vendorId })
    .select("ownerUserId")
    .first();

  return {
    title: `${finding.checkTitle} on ${finding.resourceId}`,
    ownerUserId: vendor?.ownerUserId ?? null,
  };
}
