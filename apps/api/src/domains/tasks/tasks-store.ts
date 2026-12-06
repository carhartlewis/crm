import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "../compliance/compliance-kit.ts";
import type { Origin, WriteCall } from "../compliance/context.ts";
import type { Actor } from "../records/record-writes.ts";
import type { CreateTaskInput, UpdateTaskInput } from "./tasks.ts";
import { pgTasksStore } from "./tasks-store-pg.ts";

/** The port for tasks: each call writes in one transaction. */
export interface TasksStoreService {
  readonly create: (actor: Actor, input: CreateTaskInput, origin: Origin) => WriteCall<void>;
  readonly update: (actor: Actor, id: string, input: UpdateTaskInput) => WriteCall<void>;
}

export class TasksStore extends Context.Service<TasksStore, TasksStoreService>()(
  "@comp/api/tasks/TasksStore",
) {
  /** The Postgres adapter; needs `ComplianceKit`. */
  static readonly layer = Layer.effect(
    TasksStore,
    Effect.gen(function* () {
      return pgTasksStore(yield* ComplianceKit);
    }),
  );
}
