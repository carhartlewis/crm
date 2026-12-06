import {
  POLICIES_SYNC_PATH,
  POLICY_CONTROLS_SYNC_PATH,
  POLICY_VERSIONS_SYNC_PATH,
  type PolicyVersionDetail,
} from "@comp/core/api";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { mutationOptions, queryOptions } from "@tanstack/react-query";
import { request } from "../api-fetch.ts";
import { readOnly, readOnlyBy } from "../read-only-collection.ts";
import { syncedRecords } from "../synced-records.ts";
import type { Policy, PolicyControl, PolicyVersion } from "./rows.ts";
import { patchOf, writeAndAwait } from "./write.ts";

const EDITABLE = [
  "name",
  "description",
  "owner_user_id",
  "approver_user_id",
  "review_frequency",
  "next_review_at",
  "classification",
  "audience",
] as const;

export const policiesCollection = syncedRecords<Policy>({
  name: "policies",
  syncPath: POLICIES_SYNC_PATH,
  writePath: "/api/policies",
  createBody: (row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    owner_user_id: row.owner_user_id,
    approver_user_id: row.approver_user_id,
    review_frequency: row.review_frequency,
  }),
  // Status changes through its own calls; archiving is the one a member makes here.
  patchBody: (changes) =>
    changes.status === "archived"
      ? { ...patchOf(changes, EDITABLE), archived: true }
      : patchOf(changes, EDITABLE),
});

export type PoliciesCollection = ReturnType<typeof policiesCollection>;

export const policyVersionsCollection = readOnly<PolicyVersion>(
  "policy-versions",
  POLICY_VERSIONS_SYNC_PATH,
);

export const policyControlsCollection = readOnlyBy<PolicyControl>(
  "policy-controls",
  POLICY_CONTROLS_SYNC_PATH,
  (row) => `${row.policy_id}:${row.control_id}`,
);

/** A version's Markdown, which its shape leaves out. Versions never change once written. */
export const policyVersionQuery = (policyId: string, versionId: string) =>
  queryOptions({
    queryKey: ["policies", policyId, "versions", versionId],
    queryFn: () =>
      request<typeof PolicyVersionDetail.Type>(
        `/api/policies/${encodeURIComponent(policyId)}/versions/${encodeURIComponent(versionId)}`,
      ),
    staleTime: Number.POSITIVE_INFINITY,
  });

export interface PolicyInput {
  readonly name: string;
  /** What it covers, such as a template's description. */
  readonly description?: string | null;
  readonly owner_user_id: string | null;
  readonly approver_user_id: string | null;
  readonly review_frequency: string;
}

export function newPolicy(workspaceId: string, input: PolicyInput): Policy {
  const now = new Date().toISOString();

  return {
    id: createId(ID_PREFIXES.policy),
    workspace_id: workspaceId,
    name: input.name,
    description: input.description ?? null,
    status: "draft",
    owner_user_id: input.owner_user_id,
    approver_user_id: input.approver_user_id,
    review_frequency: input.review_frequency,
    next_review_at: null,
    classification: "internal",
    audience: "everyone",
    published_version_id: null,
    facts: {},
    created_at: now,
    updated_at: now,
  };
}

/** A control a policy proves, and the ERL item it proves there when a template names one. */
export interface PolicyControlInput {
  readonly control_id: string;
  readonly evidence_code: string | null;
}

/** Creates a policy, then links its controls once it exists. */
export const createPolicyMutation = mutationOptions({
  mutationKey: ["policies", "create"],
  mutationFn: async (args: {
    collection: PoliciesCollection;
    workspaceId: string;
    input: PolicyInput;
    controls: readonly PolicyControlInput[];
  }) => {
    const row = newPolicy(args.workspaceId, args.input);

    await args.collection.insert(row).when("settled");

    if (args.controls.length > 0) {
      await setPolicyControls(args.workspaceId, row.id, args.controls);
    }

    return row.id;
  },
});

/** Replaces the controls a policy proves. */
export function setPolicyControls(
  workspaceId: string,
  policyId: string,
  controls: readonly PolicyControlInput[],
) {
  return writeAndAwait(
    policyControlsCollection(workspaceId),
    `/api/policies/${encodeURIComponent(policyId)}`,
    "PATCH",
    {
      controls: controls.map((control) =>
        control.evidence_code === null
          ? { control_id: control.control_id }
          : { control_id: control.control_id, evidence_code: control.evidence_code },
      ),
    },
  );
}

/**
 * The picker's controls as links: a control the policy already proves keeps its ERL item, a new
 * one has none.
 */
export function pickedPolicyControls(
  current: readonly PolicyControl[],
  picked: readonly string[],
): readonly PolicyControlInput[] {
  return picked.map((control_id) => ({
    control_id,
    evidence_code: current.find((link) => link.control_id === control_id)?.evidence_code ?? null,
  }));
}

export const policyControlsMutation = mutationOptions({
  mutationKey: ["policies", "controls"],
  mutationFn: (args: {
    workspaceId: string;
    policyId: string;
    controls: readonly PolicyControlInput[];
  }) => setPolicyControls(args.workspaceId, args.policyId, args.controls),
});

/** Submits a draft version of a policy's text for review by its approver. */
export const draftVersionMutation = mutationOptions({
  mutationKey: ["policies", "draft"],
  mutationFn: (args: {
    workspaceId: string;
    policyId: string;
    body: string;
    facts?: PolicyVersion["facts"];
  }) =>
    writeAndAwait(
      policyVersionsCollection(args.workspaceId),
      `/api/policies/${encodeURIComponent(args.policyId)}/versions`,
      "POST",
      { id: createId(ID_PREFIXES.policy_version), body: args.body, facts: args.facts },
    ),
});

/** Publishes or declines one draft (its approver, owners and admins). */
export const decideVersionMutation = mutationOptions({
  mutationKey: ["policies", "decide"],
  mutationFn: (args: {
    workspaceId: string;
    policyId: string;
    versionId: string;
    decision: "publish" | "decline";
  }) =>
    writeAndAwait(
      policiesCollection(args.workspaceId),
      `/api/policies/${encodeURIComponent(args.policyId)}/${args.decision}`,
      "POST",
      { version_id: args.versionId },
    ),
});

/**
 * Takes the published version back (its approver, owners and admins). Publishing that version
 * again keeps its signatures.
 */
export const unpublishPolicyMutation = mutationOptions({
  mutationKey: ["policies", "unpublish"],
  mutationFn: (args: { workspaceId: string; policyId: string }) =>
    writeAndAwait(
      policiesCollection(args.workspaceId),
      `/api/policies/${encodeURIComponent(args.policyId)}/unpublish`,
      "POST",
    ),
});

/** The viewer acknowledges the published version, as a check on their person. */
export const acknowledgePolicyMutation = mutationOptions({
  mutationKey: ["policies", "acknowledge"],
  mutationFn: async (args: { workspaceId: string; policyId: string }) => {
    const { personChecksCollection } = await import("./people.ts");

    return writeAndAwait(
      personChecksCollection(args.workspaceId),
      `/api/policies/${encodeURIComponent(args.policyId)}/acknowledge`,
      "POST",
    );
  },
});
