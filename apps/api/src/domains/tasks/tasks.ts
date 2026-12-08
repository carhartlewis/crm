import type { TaskPriority, TaskStatus } from "@comp/core/compliance";
import { Context, Effect, Layer } from "effect";
import { type ComplianceError, type Origin, txidOf } from "../compliance/context.ts";
import type { Actor } from "../records/record-writes.ts";
import { dieOnStoreError } from "../../platform/failures.ts";
import { TasksStore } from "./tasks-store.ts";

/**
 * Tasks (spec 4.4, 8.4.1, 12). Members create and edit their own tasks; a hub task can be
 * reassigned and rescheduled, but it closes only with its source, so it refuses `done`,
 * `canceled` and archiving. A hub task (ADR 0059) takes its due date and priority from its
 * items; reassigning it reassigns its items too.
 */

export interface LinkedRecords {
  readonly control_id?: string | null | undefined;
  readonly evidence_id?: string | null | undefined;
  readonly risk_id?: string | null | undefined;
  readonly person_id?: string | null | undefined;
  readonly vendor_id?: string | null | undefined;
  readonly policy_id?: string | null | undefined;
  /** A framework or one of its requirements the task is about (ADR 0067). */
  readonly framework_id?: string | null | undefined;
  readonly requirement_id?: string | null | undefined;
}

export interface CreateTaskInput extends LinkedRecords {
  readonly id: string;
  readonly title: string;
  readonly description?: string | null | undefined;
  readonly priority?: TaskPriority | undefined;
  readonly assignee_user_id?: string | null | undefined;
  readonly due_at?: string | null | undefined;
}

export interface UpdateTaskInput {
  readonly title?: string | undefined;
  readonly description?: string | null | undefined;
  readonly status?: TaskStatus | undefined;
  readonly priority?: TaskPriority | undefined;
  readonly assignee_user_id?: string | null | undefined;
  readonly due_at?: string | null | undefined;
  readonly archived?: boolean | undefined;
  /** Ties the task to a framework or one of its requirements; null unties it. */
  readonly framework_id?: string | null | undefined;
  readonly requirement_id?: string | null | undefined;
}

type Written = Effect.Effect<{ readonly txid: number }, ComplianceError>;

export interface TasksService {
  readonly create: (actor: Actor, input: CreateTaskInput, origin?: Origin) => Written;
  readonly update: (actor: Actor, id: string, input: UpdateTaskInput) => Written;
}

export class Tasks extends Context.Service<Tasks, TasksService>()("@comp/api/tasks/Tasks") {
  /** Needs `TasksStore`. */
  static readonly layer = Layer.effect(
    Tasks,
    Effect.gen(function* () {
      const store = yield* TasksStore;

      const create = Effect.fn("Tasks.create")(function* (
        actor: Actor,
        input: CreateTaskInput,
        origin: Origin = "member",
      ) {
        return txidOf(yield* store.create(actor, input, origin));
      }, dieOnStoreError);

      const update = Effect.fn("Tasks.update")(function* (
        actor: Actor,
        id: string,
        input: UpdateTaskInput,
      ) {
        return txidOf(yield* store.update(actor, id, input));
      }, dieOnStoreError);

      return Tasks.of({ create, update });
    }),
  );
}
