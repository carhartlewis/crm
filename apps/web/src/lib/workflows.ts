import type {
  ChatHistory,
  WorkflowComparison as ComparisonSchema,
  WorkflowDetail,
  WorkflowRunDetail as RunDetailSchema,
} from "@comp/core/api";
import { queryOptions } from "@tanstack/react-query";
import { request } from "./api-fetch.ts";

/** The answers of the Workflows API (`WorkflowsApi` in `@comp/core/api`). */
export type WorkflowRunDetail = typeof RunDetailSchema.Type;

export type WorkflowComparison = typeof ComparisonSchema.Type;

export type { WorkflowDetail };

/**
 * Workflow reads that never sync (spec 8.9, ADR 0038, ADR 0042): what the server works out per
 * member (`canEdit`, a newer preset), one step's code, the preset compare, the chat and the fill
 * estimate. The draft's graph, versions and run details sync instead. Light on purpose: route
 * loaders import this module statically. The synced rows and every write are in
 * `synced-workflows.ts`, which loaders import dynamically so TanStack DB stays out of cold entry.
 */

/** Query keys. The user and the workspace are in every key, so one account never reads another's cache. */
export const workflowKeys = {
  all: ["workflows"] as const,
  workspace: (userId: string, workspaceId: string) =>
    [...workflowKeys.all, userId, workspaceId] as const,
  detail: (userId: string, workspaceId: string, id: string) =>
    [...workflowKeys.workspace(userId, workspaceId), id] as const,
  /** Holds the synced draft revision: each draft write reads the code again, under a new key. */
  stepCode: (userId: string, workspaceId: string, id: string, key: string, revision: number) =>
    [...workflowKeys.detail(userId, workspaceId, id), "steps", key, revision] as const,
  run: (userId: string, workspaceId: string, id: string, runId: string) =>
    [...workflowKeys.detail(userId, workspaceId, id), "runs", runId] as const,
  /** Holds the synced draft revision, as `stepCode` does. */
  compare: (
    userId: string,
    workspaceId: string,
    id: string,
    against: CompareAgainst,
    revision: number,
  ) => [...workflowKeys.detail(userId, workspaceId, id), "compare", against, revision] as const,
  /** Not under `detail`: refreshing the detail never touches the chat that is streaming. */
  chat: (userId: string, workspaceId: string, id: string) =>
    [...workflowKeys.workspace(userId, workspaceId), "chat", id] as const,
  fillEstimate: (userId: string, workspaceId: string, fieldId: string, refill: boolean) =>
    [...workflowKeys.workspace(userId, workspaceId), "fill", fieldId, refill] as const,
};

/** What Compare reads against the preset: the draft, or the active version. */
export type CompareAgainst = "draft" | "active";

const workflowPath = (id: string) => `/api/workflows/${encodeURIComponent(id)}`;

/**
 * One workflow as the API works it out for the member. The editor reads what never syncs from it:
 * `canEdit` (the member's role) and `presetUpdate` (the server's preset catalog). Everything else
 * comes from the synced row; only a row the API has not derived the draft columns for yet
 * (`draft_revision` 0, ADR 0042) shows this read's draft. Refetched on each visit and after a reset.
 */
export const workflowDetailQuery = (userId: string, workspaceId: string, id: string) =>
  queryOptions({
    queryKey: workflowKeys.detail(userId, workspaceId, id),
    queryFn: () => request<WorkflowDetail>(workflowPath(id)),
    staleTime: 0,
  });

/**
 * One step's code from the draft at the synced `revision`, for the Code tab. Null for an agent
 * step. A draft write moves the revision, so the tab reads the new code without a refetch call.
 */
export const stepCodeQuery = (
  userId: string,
  workspaceId: string,
  id: string,
  key: string,
  revision: number,
) =>
  queryOptions({
    queryKey: workflowKeys.stepCode(userId, workspaceId, id, key, revision),
    queryFn: () =>
      request<{ key: string; code: string | null }>(
        `${workflowPath(id)}/steps/${encodeURIComponent(key)}`,
      ),
    staleTime: 0,
  });

/**
 * A system workflow's draft (or active version) against its preset: the line diff of Compare, at
 * the synced draft `revision`.
 */
export const compareQuery = (
  userId: string,
  workspaceId: string,
  id: string,
  against: CompareAgainst,
  revision: number,
) =>
  queryOptions({
    queryKey: workflowKeys.compare(userId, workspaceId, id, against, revision),
    queryFn: () => request<WorkflowComparison>(`${workflowPath(id)}/compare?against=${against}`),
    staleTime: 0,
  });

/**
 * The member's chat with the `workflows` agent: its session and saved events. The API makes the
 * session on first open. Refetched on each visit, as chat history is.
 */
export const workflowChatQuery = (userId: string, workspaceId: string, id: string) =>
  queryOptions({
    queryKey: workflowKeys.chat(userId, workspaceId, id),
    queryFn: () => request<ChatHistory>(`${workflowPath(id)}/chat`),
    staleTime: 0,
  });

/** How many records "Fill the rest" would fill, and the most one run fills (spec 9.1). */
export interface FillEstimate {
  readonly count: number;
  readonly max: number;
  readonly entity: string;
  readonly label: string;
}

/** Above this many records, "Fill the rest" asks before it starts (spec 9.1). */
export const FILL_CONFIRM_ABOVE = 50;

/**
 * The fill's cost check: read it on press, then start at once (50 or fewer), confirm (more), or
 * say the field has too many empty records (more than `max`). Always fresh: records change.
 */
export const fillEstimateQuery = (
  userId: string,
  workspaceId: string,
  fieldId: string,
  refill = false,
) =>
  queryOptions({
    queryKey: workflowKeys.fillEstimate(userId, workspaceId, fieldId, refill),
    queryFn: () =>
      request<FillEstimate>(
        `/api/fields/${encodeURIComponent(fieldId)}/fill/estimate${refill ? "?refill=1" : ""}`,
      ),
    staleTime: 0,
  });

/** What a press of "Fill the rest" does after the estimate. */
export type FillDecision = "start" | "confirm" | "too_many" | "nothing";

export function fillDecision(estimate: Pick<FillEstimate, "count" | "max">): FillDecision {
  if (estimate.count === 0) return "nothing";

  if (estimate.count > estimate.max) return "too_many";

  return estimate.count > FILL_CONFIRM_ABOVE ? "confirm" : "start";
}
