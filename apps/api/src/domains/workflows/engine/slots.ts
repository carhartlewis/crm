import { Context, Effect, Layer } from "effect";
import type { StoreError } from "../../../platform/failures.ts";
import { makeRedisSlots } from "./slots-adapter.ts";

/**
 * Workspace slots for workflows (spec 5.1 step 2). Each workflow of a workspace has its own set:
 * `comp:workflow:slots:<workspace>:<workflow>`, a sorted set of executions scored by when their
 * lease ends. An execution is a run (`<runId>`) or one item of an `each` step
 * (`<runId>:<nodeKey>:<index>`). The limit is `workflow.concurrency`, so a big fill never starves
 * research, which has its own sets. Moved from the research queue's slots (ADR 0030, 0031).
 */
export interface WorkflowSlotsService {
  /**
   * Takes a slot until `leaseUntil`, freeing lapsed slots first. True when the execution now holds
   * one, including a slot it already held (its lease is renewed).
   */
  readonly acquire: (
    workspaceId: string,
    workflowId: string,
    member: string,
    at: number,
    leaseUntil: number,
    limit: number,
  ) => Effect.Effect<boolean, StoreError>;
  readonly release: (
    workspaceId: string,
    workflowId: string,
    member: string,
  ) => Effect.Effect<void, StoreError>;
}

export class WorkflowSlots extends Context.Service<WorkflowSlots, WorkflowSlotsService>()(
  "@comp/api/workflows/WorkflowSlots",
) {
  /** The Redis slots, on their own connection that closes with the layer. */
  static readonly layer = Layer.effect(WorkflowSlots, makeRedisSlots);
}

/** The slot of a run's own work. */
export const runMember = (runId: string) => runId;

/** The slot of one item of an `each` step. */
export const itemMember = (runId: string, nodeKey: string, index: number) =>
  `${runId}:${nodeKey}:${index}`;
