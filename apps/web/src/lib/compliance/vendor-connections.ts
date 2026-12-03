import {
  type CompleteConnection,
  type ConnectionStart,
  SOURCE_CONTROL_LINKS_SYNC_PATH,
  VENDOR_FINDINGS_SYNC_PATH,
  VENDOR_SCANS_SYNC_PATH,
} from "@comp/core/api";
import type { LinkSourceKind } from "@comp/core/compliance";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { Access } from "@comp/integrations";
import { mutationOptions } from "@tanstack/react-query";
import { request } from "../api-fetch.ts";
import {
  type Connection,
  type ConnectionsCollection,
  connectionsCollection,
} from "../connections.ts";
import { readOnly, readOnlyBy } from "../read-only-collection.ts";
import { syncedWrite } from "../sync-collections.ts";
import type { LinkEntry } from "./finding-rules.ts";
import type { AcceptanceInput } from "./risks.ts";
import type { SourceControlLink, VendorFinding, VendorScan } from "./rows.ts";
import { vendorDocumentsCollection } from "./vendors.ts";
import { writeAndAwait } from "./write.ts";

/**
 * Vendor connections, scans, findings and control links (spec 9.1). Every collection is per
 * workspace (`readOnly` wraps `perWorkspace`); every write calls the API and waits for its txid.
 * The connection collection itself is `connectionsCollection` (`lib/connections.ts`): its shape
 * leaves `credentials` out.
 */

export const vendorScansCollection = readOnly<VendorScan>("vendor-scans", VENDOR_SCANS_SYNC_PATH);

export const vendorFindingsCollection = readOnly<VendorFinding>(
  "vendor-findings",
  VENDOR_FINDINGS_SYNC_PATH,
);

export const sourceControlLinksCollection = readOnlyBy<SourceControlLink>(
  "source-control-links",
  SOURCE_CONTROL_LINKS_SYNC_PATH,
  (row) => `${row.source_kind}:${row.source_id}:${row.scf_control_id}`,
);

/**
 * Starts a connect of the vendor's integration, or a reconnect of one connection
 * (`POST /api/vendors/:id/connect`). A redirect leaves the page for the app's sign-in (in the
 * desktop app, the system browser); `aws-role` and `api-key` return what the connect dialog
 * shows.
 */
export const startConnectMutation = mutationOptions({
  mutationKey: ["vendor-connections", "start"],
  mutationFn: async (args: {
    vendorId: string;
    access?: Access;
    connectionId?: string;
  }): Promise<ConnectionStart> => {
    const started = await request<ConnectionStart>(
      `/api/vendors/${encodeURIComponent(args.vendorId)}/connect`,
      {
        method: "POST",
        body: JSON.stringify({ access: args.access, connection_id: args.connectionId }),
      },
    );

    if (started.kind === "redirect") window.location.assign(started.url);

    return started;
  },
});

/**
 * Finishes an `aws-role` or `api-key` connect: the API checks it with one read call, saves the
 * connection and starts the first scan. Settles once the connection has synced.
 */
export const completeConnectMutation = mutationOptions({
  mutationKey: ["vendor-connections", "complete"],
  mutationFn: async (args: {
    workspaceId: string;
    connectionId: string;
    input: CompleteConnection;
  }) => {
    const collection = connectionsCollection(args.workspaceId);

    void collection.preload();

    const { txid } = await syncedWrite(
      `/api/connections/${encodeURIComponent(args.connectionId)}/complete`,
      "POST",
      args.input.kind === "aws-role"
        ? { kind: "aws-role", role_arn: args.input.role_arn }
        : { kind: "api-key", values: args.input.values },
    );

    await collection.utils.awaitTxId(txid);

    return args.connectionId;
  },
});

/** Changes a connection's access, scan interval or pause: shown at once, rolled back if refused. */
export const updateConnectionMutation = mutationOptions({
  mutationKey: ["vendor-connections", "update"],
  mutationFn: async (args: {
    collection: ConnectionsCollection;
    id: string;
    patch: Partial<Pick<Connection, "access" | "scan_interval_minutes" | "status">>;
  }) => {
    await args.collection
      .update(args.id, (draft) => {
        Object.assign(draft, args.patch);
      })
      .when("settled");
  },
});

/** Deletes a connection and its credentials; its findings stay with the vendor. */
export const disconnectConnectionMutation = mutationOptions({
  mutationKey: ["vendor-connections", "disconnect"],
  mutationFn: async (args: { collection: ConnectionsCollection; id: string }) => {
    await args.collection.delete(args.id).when("settled");
  },
});

/**
 * Scan now (any member): queues a read-only scan, or answers with the scan that already runs.
 * Settles once the scan row has synced.
 */
export const scanNowMutation = mutationOptions({
  mutationKey: ["vendor-connections", "scan"],
  mutationFn: async (args: { workspaceId: string; connectionId: string }) => {
    const scans = vendorScansCollection(args.workspaceId);

    void scans.preload();

    const started = await request<{ scan_id: string; active: boolean; txid: number }>(
      `/api/connections/${encodeURIComponent(args.connectionId)}/scan`,
      { method: "POST" },
    );

    await scans.utils.awaitTxId(started.txid);

    return { scanId: started.scan_id, alreadyRunning: started.active };
  },
});

/**
 * Sets a finding's status. Won't fix on a high or critical finding sends a risk acceptance
 * (owners and admins); the API refuses it without one.
 */
export const setFindingStatusMutation = mutationOptions({
  mutationKey: ["vendor-findings", "status"],
  mutationFn: (args: {
    workspaceId: string;
    findingId: string;
    status: string;
    acceptance?: AcceptanceInput;
  }) =>
    writeAndAwait(
      vendorFindingsCollection(args.workspaceId),
      `/api/vendor-findings/${encodeURIComponent(args.findingId)}`,
      "PATCH",
      {
        status: args.status,
        acceptance: args.acceptance
          ? {
              id: createId(ID_PREFIXES.risk_acceptance),
              note: args.acceptance.note ?? undefined,
              residual_likelihood: args.acceptance.residual_likelihood,
              residual_impact: args.acceptance.residual_impact,
              expires_at: new Date(`${args.acceptance.expires_on}T23:59:59`).toISOString(),
            }
          : undefined,
      },
    ),
});

/**
 * Replaces a source's control links (`PATCH /api/control-links`): a control left out is removed,
 * a new one is a member link, and a member link wins over Jev's.
 */
export const updateLinksMutation = mutationOptions({
  mutationKey: ["control-links", "update"],
  mutationFn: (args: {
    workspaceId: string;
    sourceKind: LinkSourceKind;
    sourceId: string;
    links: readonly LinkEntry[];
  }) =>
    writeAndAwait(sourceControlLinksCollection(args.workspaceId), "/api/control-links", "PATCH", {
      source_kind: args.sourceKind,
      source_id: args.sourceId,
      links: args.links.map((link) => ({
        scf_control_id: link.scf_control_id,
        evidence_code: link.evidence_code,
      })),
    }),
});

/** Sets whether an ISO 27001 certificate's scope covers the service. A member's value stays. */
export const updateDocumentMutation = mutationOptions({
  mutationKey: ["vendor-documents", "update"],
  mutationFn: (args: { workspaceId: string; id: string; scopeCoversService: string }) =>
    writeAndAwait(
      vendorDocumentsCollection(args.workspaceId),
      `/api/vendor-documents/${encodeURIComponent(args.id)}`,
      "PATCH",
      { scope_covers_service: args.scopeCoversService },
    ),
});
