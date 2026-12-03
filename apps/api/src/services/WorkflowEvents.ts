import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { Queue } from "bullmq";
import { Context, Effect, Layer, Redacted } from "effect";
import { AppConfig } from "../config.ts";
import { Postgres } from "./Postgres.ts";
import type { DbTx } from "./txid.ts";
import type { EngineJobs } from "./workflow-engine.ts";
import { createWorkflowQueue } from "./workflow-bullmq.ts";
import { recordWorkflowEvent, type WorkflowEventInput } from "./workflow-events.ts";

/**
 * Workflow events as an Effect service (spec 4.5). Writes record events in their own
 * transaction (`RecordTx.event`, or `record` with a Prisma transaction); after the commit they
 * call `wake()`, which adds the deduplicated `dispatch` job. The service also owns the
 * `workflows` queue that `WorkflowEngine` runs, so producers need no worker.
 */
export interface WorkflowEventsService {
  /** Inserts one event in the write's own transaction. */
  readonly record: (tx: DbTx, event: WorkflowEventInput) => Promise<void>;
  /** Inserts events that no record write carries (`member.joined`), then wakes dispatch. */
  readonly recordNow: (events: readonly WorkflowEventInput[]) => Promise<void>;
  /** After the commit: the deduplicated `dispatch` job. Never fails the caller. */
  readonly wake: () => void;
  /** The `workflows` queue's jobs, for the engine. */
  readonly jobs: EngineJobs & { readonly provision: (workspaceId: string) => Promise<void> };
  readonly queue: Queue;
}

const log = (message: string, cause?: unknown) =>
  void Effect.runFork(Effect.logWarning(message, cause));

export class WorkflowEvents extends Context.Service<WorkflowEvents, WorkflowEventsService>()(
  "@comp/api/services/WorkflowEvents",
) {
  static readonly layer = Layer.effect(
    WorkflowEvents,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const pool = yield* Postgres;

      const { queue, jobs } = yield* Effect.acquireRelease(
        Effect.sync(() => createWorkflowQueue(Redacted.value(config.redisUrl))),
        ({ queue: open }) => Effect.promise(() => open.close()),
      );

      const wake = () => {
        jobs
          .wake()
          .catch((cause: unknown) =>
            log("workflows: wake failed; the minute dispatch picks it up", cause),
          );
      };

      return WorkflowEvents.of({
        record: recordWorkflowEvent,
        recordNow: async (events) => {
          if (events.length === 0) return;

          await pool.query(
            `INSERT INTO workflow_event (id, workspace_id, type, subject_id, actor_user_id)
             SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[])`,
            [
              events.map(() => createId(ID_PREFIXES.workflow_event)),
              events.map((event) => event.workspaceId),
              events.map((event) => event.type),
              events.map((event) => event.subjectId),
              events.map((event) => event.actorUserId),
            ],
          );
          wake();
        },
        wake,
        jobs,
        queue,
      });
    }),
  ).pipe(Layer.provide(Postgres.layer));
}
