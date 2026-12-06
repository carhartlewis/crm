import { TASK_EVENTS } from "@comp/compliance/adapters";
import type { TaskOp } from "@comp/compliance/tasks";
import { Effect } from "effect";
import type { Listener } from "../../listener.ts";
import { advisoryLock, sharedAdvisoryLock } from "../../writers/columns/locks-pg.ts";
import { retireOldTasks } from "../../writers/tasks-pg.ts";
import { step } from "../run.ts";
import { opsOf, workspaceLock } from "./task-events.ts";
import { reconcileOps } from "./task-reconcile.ts";

/**
 * `tasks` (spec 8.4.1): the core task rules and every adapter's task rules, as the pure planners
 * of `@comp/compliance/tasks` over current rows, applied through `TaskWriter`. Each rule has its
 * own `subject_ref` prefix, so a rule and subject never get two tasks.
 */
export const tasks: Listener = {
  id: "tasks",
  // 7: one task per kind of work, its records as items (ADR 0059).
  version: 8,
  events: TASK_EVENTS,
  emits: ["task.created", "task.completed", "task.items_changed"],
  daily: true,
  apply: (events, _prepared, ctx) =>
    step(
      "tasks",
      Effect.gen(function* () {
        yield* sharedAdvisoryLock(ctx.tx, workspaceLock(ctx.workspaceId));

        // Every event is planned first, under its subjects' locks, and the operations are
        // written once after: the writer then locks kind rows (ADR 0059) after every subject
        // lock, so two deliveries never wait on each other's kind row and subject in turn.
        const ops: TaskOp[] = [];

        // One event after another, in order.
        for (const event of events) ops.push(...(yield* opsOf(ctx, event)));

        yield* ctx.writers.tasks.apply(ctx, ops);
      }),
    ),
  reconcile: (_workspaceId, ctx) =>
    step(
      "tasks",
      Effect.gen(function* () {
        yield* advisoryLock(ctx.tx, workspaceLock(ctx.workspaceId));
        // The per-record tasks from before ADR 0059 give way to their kind tasks' items.
        yield* retireOldTasks(ctx.tx, ctx);
        yield* ctx.writers.tasks.apply(ctx, yield* reconcileOps(ctx));
      }),
    ),
};
