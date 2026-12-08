import { Schema } from "effect";
import { TaskPriority, TaskStatus } from "../compliance/index.ts";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { Patchable, Text, TxId } from "./record-endpoints.ts";
import { ComplianceErrors, Time } from "./compliance-common.ts";
import { Authentication } from "./authentication.ts";

const LinkedRecords = {
  control_id: Schema.optional(Text),
  evidence_id: Schema.optional(Text),
  risk_id: Schema.optional(Text),
  person_id: Schema.optional(Text),
  vendor_id: Schema.optional(Text),
  policy_id: Schema.optional(Text),
  /** A framework or one of its requirements the task is about (ADR 0067). */
  framework_id: Schema.optional(Text),
  requirement_id: Schema.optional(Text),
};

export const CreateTask = Schema.Struct({
  /** `createId("tsk")`. */
  id: Schema.String,
  title: Schema.String,
  description: Schema.optional(Text),
  priority: Schema.optional(TaskPriority),
  assignee_user_id: Schema.optional(Text),
  due_at: Schema.optional(Time),
  ...LinkedRecords,
});

export const UpdateTask = Schema.Struct({
  title: Schema.optional(Schema.String),
  description: Patchable,
  /** A hub task refuses `done` and `canceled`: it closes with its source. */
  status: Schema.optional(TaskStatus),
  priority: Schema.optional(TaskPriority),
  assignee_user_id: Patchable,
  due_at: Schema.optional(Time),
  /** True archives a member task, false restores it. Hub tasks refuse it. */
  archived: Schema.optional(Schema.Boolean),
  /** Ties the task to a framework or one of its requirements; null unties it (ADR 0067). */
  framework_id: Patchable,
  requirement_id: Patchable,
});

export class TasksApi extends HttpApiGroup.make("tasks")
  .add(
    HttpApiEndpoint.post("create", "/", {
      payload: CreateTask,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.patch("update", "/:id", {
      params: { id: Schema.String },
      payload: UpdateTask,
      success: TxId,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/tasks") {}
