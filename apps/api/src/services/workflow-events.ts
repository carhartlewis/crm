import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { DbTx } from "./txid.ts";

/**
 * Workflow events (spec 4.5): facts the API writes to the `workflow_event` outbox in the
 * transaction that caused them. They hold ids only. After the commit, `wake()` adds the
 * deduplicated `dispatch` job; the minute scheduler is the recovery path.
 */
export interface WorkflowEventInput {
  readonly type: string;
  readonly workspaceId: string;
  readonly subjectId: string | null;
  readonly actorUserId: string | null;
}

/** Inserts one event in the write's own transaction, so it exists only if the write commits. */
export async function recordWorkflowEvent(tx: DbTx, event: WorkflowEventInput) {
  await tx.orm.public.WorkflowEvent.create({
    id: createId(ID_PREFIXES.workflow_event),
    workspaceId: event.workspaceId,
    type: event.type,
    subjectId: event.subjectId,
    actorUserId: event.actorUserId,
  });
}
