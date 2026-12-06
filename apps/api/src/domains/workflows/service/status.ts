import { Invalid } from "@comp/core/api";
import { Effect, Result } from "effect";
import { dieOnStoreError } from "../../../platform/failures.ts";
import {
  checkOf,
  checkRefusal,
  editableOf,
  listenerOf,
  type WorkflowActor,
} from "../drafts/access.ts";
import type { WorkflowAdminStoreService } from "../workflow-admin-store.ts";
import { workflowDescriptionProblem, workflowNameProblem } from "../workflow-draft.ts";
import type { CheckResume } from "./check-resume.ts";

export type StatusAction = "pause" | "resume" | "archive";

/** Renaming, undo, and the status changes: pause, resume, archive, one or many (spec 5.4, 6). */
export function statusMethods(store: WorkflowAdminStoreService, checks: CheckResume["Service"]) {
  /** Moves the workflow's status; a workflow already there gets a write the shape shows. */
  const setStatus = Effect.fn("Workflows.setStatus")(function* (
    actor: WorkflowActor,
    id: string,
    action: StatusAction,
  ) {
    const { workflow, workspaceId } = yield* editableOf(store, actor, id);
    const target = action === "pause" ? "paused" : action === "resume" ? "active" : "archived";
    const check = checkOf(workflow);

    if (check && action === "archive")
      return yield* checkRefusal("status", "A system check cannot be archived. Pause it instead.");

    const listener = check ? listenerOf(check) : null;

    if (action !== "archive" && workflow.activeVersionId === null)
      return yield* new Invalid({ message: "Publish the workflow first." });

    if (workflow.status === target && (action !== "resume" || !workflow.suspendedReason))
      return { txid: (yield* store.updateWorkflow(workspaceId, id, {})).txid };

    const from =
      action === "pause"
        ? (["active"] as const)
        : action === "resume"
          ? (["active", "paused", "archived"] as const)
          : (["draft", "active", "paused"] as const);

    const written = yield* store.updateWorkflow(
      workspaceId,
      id,
      {
        status: target,
        clearSuspension: action === "resume",
        // A check's deliveries wait while it is paused (ADR 0057).
        deliveries:
          listener && action !== "archive" ? { listener, hold: action === "pause" } : null,
      },
      from,
    );

    if (written.changed && check && action === "resume") yield* checks.resumed(workspaceId, check);

    if (!written.changed)
      return yield* new Invalid({
        message:
          action === "pause"
            ? "Only an active workflow can be paused."
            : "The workflow changed. Try again.",
      });

    return { txid: written.txid };
  }, dieOnStoreError);

  const bulk = Effect.fn("Workflows.bulk")(function* (
    actor: WorkflowActor,
    action: StatusAction,
    ids: readonly string[],
  ) {
    let txid = 0;
    const done: string[] = [];
    const skipped: { id: string; message: string }[] = [];

    for (const id of new Set(ids)) {
      const result = yield* Effect.result(setStatus(actor, id, action));

      if (Result.isSuccess(result)) {
        txid = Math.max(txid, result.success.txid);
        done.push(id);
      } else skipped.push({ id, message: result.failure.message });
    }

    return { txid, done, skipped };
  });

  const update = Effect.fn("Workflows.update")(function* (
    actor: WorkflowActor,
    id: string,
    patch: { readonly name?: string | undefined; readonly description?: string | undefined },
  ) {
    const { workspaceId, workflow } = yield* editableOf(store, actor, id);

    if (checkOf(workflow) && (patch.name !== undefined || patch.description !== undefined))
      return yield* checkRefusal("name", "A system check keeps its name and description.");

    const name = patch.name?.trim();
    const description = patch.description?.trim();

    const problem =
      (name === undefined ? null : workflowNameProblem(name)) ??
      (description === undefined ? null : workflowDescriptionProblem(description));

    if (problem) return yield* new Invalid({ message: problem });

    const written = yield* store.updateWorkflow(workspaceId, id, { name, description });

    return { txid: written.txid };
  }, dieOnStoreError);

  const undoDraft = Effect.fn("Workflows.undoDraft")(function* (actor: WorkflowActor, id: string) {
    const { workspaceId, workflow } = yield* editableOf(store, actor, id);

    if (workflow.status === "archived")
      return yield* new Invalid({ message: "Restore the workflow before you change it." });

    const undone = yield* store.undoDraft(workspaceId, id);

    if (!undone) return yield* new Invalid({ message: "There is nothing to undo." });

    return undone;
  }, dieOnStoreError);

  return { setStatus, bulk, update, undoDraft };
}
