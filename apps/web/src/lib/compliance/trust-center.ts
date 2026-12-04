import {
  TRUST_CLAIMS_SYNC_PATH,
  type TrustCenterContent,
  type TrustCenterPublished,
  type TrustCenterState,
  type TxId,
} from "@comp/core/api";
import { mutationOptions, queryOptions } from "@tanstack/react-query";
import { request } from "../api-fetch.ts";
import { readOnly } from "../read-only-collection.ts";
import type { TrustClaim } from "./rows.ts";

/**
 * The trust center (spec 9.7). Claims sync per workspace; the publish state and the content a
 * publish would show are not synced (the `trust_center` row never syncs), so they are queries,
 * refreshed after each publish or withdraw.
 */

export const trustClaimsCollection = readOnly<TrustClaim>("trust-claims", TRUST_CLAIMS_SYNC_PATH);

export const trustCenterKeys = {
  all: ["trust-center"] as const,
  workspace: (workspaceId: string) => [...trustCenterKeys.all, workspaceId] as const,
};

/** What the site shows now, and whether anything changed since it was published. */
export const trustCenterQuery = (workspaceId: string) =>
  queryOptions({
    queryKey: [...trustCenterKeys.workspace(workspaceId), "state"],
    queryFn: () => request<TrustCenterState>("/api/trust-center"),
    staleTime: 15_000,
  });

/** What publishing now would show, built from current rows. */
export const trustContentQuery = (workspaceId: string) =>
  queryOptions({
    queryKey: [...trustCenterKeys.workspace(workspaceId), "content"],
    queryFn: () => request<TrustCenterContent>("/api/trust-center/content"),
    staleTime: 15_000,
  });

/** Publishes the current content as the site's next revision (owners and admins). */
export const publishTrustCenterMutation = mutationOptions({
  mutationKey: [...trustCenterKeys.all, "publish"],
  mutationFn: (_args: { workspaceId: string }) =>
    request<typeof TrustCenterPublished.Type>("/api/trust-center/publish", { method: "POST" }),
  onSettled: (_data, _error, { workspaceId }, _result, { client }) =>
    client.invalidateQueries({ queryKey: trustCenterKeys.workspace(workspaceId) }),
});

/** Takes the site down; Publish brings it back (owners and admins). */
export const withdrawTrustCenterMutation = mutationOptions({
  mutationKey: [...trustCenterKeys.all, "withdraw"],
  mutationFn: (_args: { workspaceId: string }) =>
    request<typeof TxId.Type>("/api/trust-center/withdraw", { method: "POST" }),
  onSettled: (_data, _error, { workspaceId }, _result, { client }) =>
    client.invalidateQueries({ queryKey: trustCenterKeys.workspace(workspaceId) }),
});
