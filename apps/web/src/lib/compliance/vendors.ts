import {
  VENDOR_DOCUMENTS_SYNC_PATH,
  VENDOR_REQUIREMENTS_SYNC_PATH,
  VENDORS_SYNC_PATH,
} from "@comp/core/api";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { mutationOptions } from "@tanstack/react-query";
import { readOnly } from "../read-only-collection.ts";
import { syncedRecords } from "../synced-records.ts";
import type { Vendor, VendorDocument, VendorRequirement } from "./rows.ts";
import { fileBody, patchOf, writeAndAwait } from "./write.ts";

const EDITABLE = [
  "name",
  "domain",
  "criticality",
  "owner_user_id",
  "data_shared",
  "is_subprocessor",
  "inherent_score",
  "residual_score",
  "review_due_at",
] as const;

export const vendorsCollection = syncedRecords<Vendor>({
  name: "vendors",
  syncPath: VENDORS_SYNC_PATH,
  writePath: "/api/vendors",
  createBody: (row) => ({
    id: row.id,
    name: row.name,
    domain: row.domain,
    criticality: row.criticality,
    owner_user_id: row.owner_user_id,
    data_shared: row.data_shared,
    is_subprocessor: row.is_subprocessor,
  }),
  // Archive and restore go through the API's flag; the other statuses are set directly.
  patchBody: (changes, original) => {
    const body = patchOf(changes, EDITABLE);

    if (changes.status === "archived") return { ...body, archived: true };

    if (changes.status !== undefined && original.status === "archived") {
      return { ...body, archived: false };
    }

    return changes.status === undefined ? body : { ...body, status: changes.status };
  },
});

export type VendorsCollection = ReturnType<typeof vendorsCollection>;

export const vendorDocumentsCollection = readOnly<VendorDocument>(
  "vendor-documents",
  VENDOR_DOCUMENTS_SYNC_PATH,
);

export const vendorRequirementsCollection = readOnly<VendorRequirement>(
  "vendor-requirements",
  VENDOR_REQUIREMENTS_SYNC_PATH,
);

export interface VendorInput {
  readonly name: string;
  readonly domain: string | null;
  readonly criticality: string;
  readonly owner_user_id: string | null;
  readonly data_shared: readonly string[];
  readonly is_subprocessor: boolean;
}

export function newVendor(workspaceId: string, input: VendorInput): Vendor {
  const now = new Date().toISOString();

  return {
    id: createId(ID_PREFIXES.vendor),
    workspace_id: workspaceId,
    name: input.name,
    domain: input.domain,
    logo: null,
    // The API fills it from the domain (spec 9.1.2).
    integration: null,
    criticality: input.criticality,
    status: "in_review",
    owner_user_id: input.owner_user_id,
    data_shared: input.data_shared,
    is_subprocessor: input.is_subprocessor,
    inherent_score: null,
    residual_score: null,
    review_due_at: null,
    created_at: now,
    updated_at: now,
  };
}

export const createVendorMutation = mutationOptions({
  mutationKey: ["vendors", "create"],
  mutationFn: async (args: {
    collection: VendorsCollection;
    workspaceId: string;
    input: VendorInput;
  }) => {
    const row = newVendor(args.workspaceId, args.input);

    await args.collection.insert(row).when("settled");

    return row.id;
  },
});

/** Uploads a vendor report, which the hub then reads (phase 2). */
export const uploadDocumentMutation = mutationOptions({
  mutationKey: ["vendors", "upload"],
  mutationFn: async (args: { workspaceId: string; vendorId: string; kind: string; file: File }) =>
    writeAndAwait(
      vendorDocumentsCollection(args.workspaceId),
      `/api/vendors/${encodeURIComponent(args.vendorId)}/documents`,
      "POST",
      {
        id: createId(ID_PREFIXES.vendor_document),
        kind: args.kind,
        file: await fileBody(args.file),
      },
    ),
});

export const decideRequirementMutation = mutationOptions({
  mutationKey: ["vendors", "requirement"],
  mutationFn: (args: { workspaceId: string; id: string; status: string }) =>
    writeAndAwait(
      vendorRequirementsCollection(args.workspaceId),
      `/api/vendor-requirements/${encodeURIComponent(args.id)}`,
      "PATCH",
      { status: args.status },
    ),
});

/** The link a vendor report opens, streamed after a membership check. */
export const documentFileUrl = (id: string) =>
  `/api/vendor-documents/${encodeURIComponent(id)}/file`;
