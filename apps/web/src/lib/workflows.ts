import type {
  ChatHistory,
  WorkflowComparison as ComparisonSchema,
  WorkflowDetail,
  WorkflowRunDetail as RunDetailSchema,
  WorkflowSubjectRun as SubjectRunSchema,
  WorkflowVersionDetail as VersionDetailSchema,
  WorkflowVersionSummary as VersionSummarySchema,
} from "@crm/core/api";
import { queryOptions } from "@tanstack/react-query";
import { request } from "./api-fetch.ts";

/** The answers of the Workflows API (`WorkflowsApi` in `@crm/core/api`). */
export type WorkflowRunDetail = typeof RunDetailSchema.Type;

export type WorkflowVersionSummary = typeof VersionSummarySchema.Type;

export type WorkflowVersionDetail = typeof VersionDetailSchema.Type;

export type WorkflowComparison = typeof ComparisonSchema.Type;

export type WorkflowSubjectRun = typeof SubjectRunSchema.Type;

export type { WorkflowDetail };

/**
 * Workflow reads that never sync (spec 8.9, ADR 0038): the draft's graph without code, one step's
 * code, a run's outputs and logs, versions, the preset compare and the fill estimate. Light on
 * purpose: route loaders import this module statically. The synced rows and every write are in
 * `synced-workflows.ts`, which loaders import dynamically so TanStack DB stays out of cold entry.
 */

/** Query keys. The user and the workspace are in every key, so one account never reads another's cache. */
export const workflowKeys = {
  all: ["workflows"] as const,
  workspace: (userId: string, workspaceId: string) =>
    [...workflowKeys.all, userId, workspaceId] as const,
  detail: (userId: string, workspaceId: string, id: string) =>
    [...workflowKeys.workspace(userId, workspaceId), id] as const,
  stepCode: (userId: string, workspaceId: string, id: string, key: string) =>
    [...workflowKeys.detail(userId, workspaceId, id), "steps", key] as const,
  run: (userId: string, workspaceId: string, id: string, runId: string) =>
    [...workflowKeys.detail(userId, workspaceId, id), "runs", runId] as const,
  versions: (userId: string, workspaceId: string, id: string) =>
    [...workflowKeys.detail(userId, workspaceId, id), "versions"] as const,
  version: (userId: string, workspaceId: string, id: string, versionId: string) =>
    [...workflowKeys.versions(userId, workspaceId, id), versionId] as const,
  compare: (userId: string, workspaceId: string, id: string, against: CompareAgainst) =>
    [...workflowKeys.detail(userId, workspaceId, id), "compare", against] as const,
  /**
   * Not under `detail`: a write or a landed agent edit refetches the detail and what hangs off
   * it, never the chat that is streaming.
   */
  chat: (userId: string, workspaceId: string, id: string) =>
    [...workflowKeys.workspace(userId, workspaceId), "chat", id] as const,
  subjectRuns: (userId: string, workspaceId: string, kind: string, subjectId: string) =>
    [...workflowKeys.workspace(userId, workspaceId), "subjects", kind, subjectId] as const,
  fillEstimate: (userId: string, workspaceId: string, fieldId: string, refill: boolean) =>
    [...workflowKeys.workspace(userId, workspaceId), "fill", fieldId, refill] as const,
};

/** What Compare reads against the preset: the draft, or the active version. */
export type CompareAgainst = "draft" | "active";

const workflowPath = (id: string) => `/api/workflows/${encodeURIComponent(id)}`;

/**
 * One workflow as the editor opens it: status, rights, publish state and the draft's graph
 * without code (each step has `hasCode`). Refetched on each visit and after each write and
 * landed agent edit; the graph is not synced.
 */
export const workflowDetailQuery = (userId: string, workspaceId: string, id: string) =>
  queryOptions({
    queryKey: workflowKeys.detail(userId, workspaceId, id),
    queryFn: () => request<WorkflowDetail>(workflowPath(id)),
    staleTime: 0,
  });

/** One step's code from the draft, for the Code tab. Null for an agent step. */
export const stepCodeQuery = (userId: string, workspaceId: string, id: string, key: string) =>
  queryOptions({
    queryKey: workflowKeys.stepCode(userId, workspaceId, id, key),
    queryFn: () =>
      request<{ key: string; code: string | null }>(
        `${workflowPath(id)}/steps/${encodeURIComponent(key)}`,
      ),
    staleTime: 0,
  });

/**
 * One run with what never syncs: its input, and each step's output, log, wait state and `each`
 * batches. Its state moves through the shapes; refetch this when a synced step row changes.
 */
export const runDetailQuery = (userId: string, workspaceId: string, id: string, runId: string) =>
  queryOptions({
    queryKey: workflowKeys.run(userId, workspaceId, id, runId),
    queryFn: () =>
      request<WorkflowRunDetail>(`${workflowPath(id)}/runs/${encodeURIComponent(runId)}`),
    staleTime: 0,
  });

/** Published versions, newest first; preview versions are never listed. */
export const versionsQuery = (userId: string, workspaceId: string, id: string) =>
  queryOptions({
    queryKey: workflowKeys.versions(userId, workspaceId, id),
    queryFn: () => request<readonly WorkflowVersionSummary[]>(`${workflowPath(id)}/versions`),
  });

/** One version with its graph (no code). Versions never change, so it stays fresh. */
export const versionQuery = (userId: string, workspaceId: string, id: string, versionId: string) =>
  queryOptions({
    queryKey: workflowKeys.version(userId, workspaceId, id, versionId),
    queryFn: () =>
      request<WorkflowVersionDetail>(
        `${workflowPath(id)}/versions/${encodeURIComponent(versionId)}`,
      ),
    staleTime: Number.POSITIVE_INFINITY,
  });

/** A system workflow's draft (or active version) against its preset: the line diff of Compare. */
export const compareQuery = (
  userId: string,
  workspaceId: string,
  id: string,
  against: CompareAgainst = "draft",
) =>
  queryOptions({
    queryKey: workflowKeys.compare(userId, workspaceId, id, against),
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

/** A record's workflow runs, newest first (the record menu's Workflow runs). */
export const subjectRunsQuery = (
  userId: string,
  workspaceId: string,
  kind: "company" | "contact" | "deal" | "user" | "field",
  subjectId: string,
) =>
  queryOptions({
    queryKey: workflowKeys.subjectRuns(userId, workspaceId, kind, subjectId),
    queryFn: () =>
      request<readonly WorkflowSubjectRun[]>(
        `/api/workflows/subjects/${encodeURIComponent(kind)}/${encodeURIComponent(subjectId)}/runs`,
      ),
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
