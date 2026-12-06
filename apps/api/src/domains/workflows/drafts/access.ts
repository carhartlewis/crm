import {
  type AgentUnavailable,
  Forbidden,
  type Invalid,
  NoActiveWorkspace,
  NotFound,
  WorkflowProblems,
} from "@comp/core/api";
import { BUILTIN_STEP_KEY, type CheckId, checkIdOf, HUB_CHECK_IDS } from "@comp/workflows/checks";
import type { Problem } from "@comp/workflows/definition";
import { LOCKED_MESSAGE } from "@comp/workflows/presets";
import { Effect } from "effect";
import { presetByKey } from "../system-presets.ts";
import type {
  AdminWorkflow,
  MemberRole,
  WorkflowAdminStoreService,
} from "../workflow-admin-store.ts";
import type { DraftOp } from "../workflow-draft.ts";
import type { EditorCaller } from "../workflow-editor-agent.ts";

/**
 * Who may do what (spec 5.4): every member reads every workflow of the workspace, sees its runs
 * and starts manual runs. Any member changes a workspace workflow; only owners and admins change
 * a system workflow (edit, rename, publish, preview, pause, resume, archive, Reset to default).
 *
 * A system check (ADR 0057, spec 10.5) is a system workflow whose built-in step the API runs.
 * Owners and admins add steps after it, preview, publish, pause, resume and reset it. Nobody
 * edits, moves or deletes the built-in step, changes its triggers or manual input, renames it,
 * starts it by hand or archives it: `lockedProblems` refuses those changes with `locked`.
 */

export type WorkflowFailure =
  | NotFound
  | NoActiveWorkspace
  | Invalid
  | Forbidden
  | AgentUnavailable
  | WorkflowProblems;

/** Who acts: the member and the workspace their session or token names. */
export interface WorkflowActor {
  readonly userId: string;
  readonly activeWorkspaceId: string | null;
  /** For the editor chat's caller headers; read from the user row when absent. */
  readonly name?: string;
  readonly email?: string;
}

/** A workflow the actor may see, with their rights. */
export interface WorkflowAccess {
  readonly workflow: AdminWorkflow;
  readonly workspaceId: string;
  readonly role: MemberRole;
  readonly canEdit: boolean;
}

export const notFound = () => new NotFound({ message: "Workflow not found" });

export const forbiddenSystem = () =>
  new Forbidden({
    message: "Only an owner or an admin can change a system workflow.",
  });

/** A change to a check's locked parts (ADR 0057): `problems` carry `locked`. */
export const lockedFailure = (problems: readonly Problem[]) =>
  new WorkflowProblems({
    message: LOCKED_MESSAGE,
    problems: problems.map(({ path, message }) => ({ path, message })),
    locked: true,
  });

/** What a check refuses outright (ADR 0057). */
export const checkRefusal = (path: string, message: string) =>
  lockedFailure([{ path, message: `${LOCKED_MESSAGE} ${message}` }]);

/** The check a workflow is, or null. */
export const checkOf = (
  workflow: Pick<AdminWorkflow, "ownerKind" | "presetKey">,
): CheckId | null => (workflow.ownerKind === "system" ? checkIdOf(workflow.presetKey) : null);

/** The preset whose locked parts a draft must keep: a check's, or none (no built-in step). */
export const lockedPresetOf = (workflow: Pick<AdminWorkflow, "ownerKind" | "presetKey">) =>
  checkOf(workflow) && workflow.presetKey ? presetByKey(workflow.presetKey) : null;

/** A check's listener, whose deliveries pause and resume with it; null for the scan check. */
export const listenerOf = (check: CheckId) => HUB_CHECK_IDS.find((id) => id === check) ?? null;

/**
 * The operations that touch a check's locked parts by name: its built-in step, its triggers, its
 * manual input and its name. Refused before they apply, so the refusal says `locked` whatever
 * else the result would break.
 */
export function lockedOps(ops: readonly DraftOp[]): Problem[] {
  return ops.flatMap((op, index): Problem[] => {
    const at = `ops[${index}]`;

    switch (op.op) {
      case "update_step":
      case "edit_step_code":
      case "replace_in_step_code":
      case "remove_step":
        return op.key === BUILTIN_STEP_KEY
          ? [{ path: at, message: `${LOCKED_MESSAGE} Its built-in step cannot be changed.` }]
          : [];
      case "set_triggers":
        return [{ path: at, message: `${LOCKED_MESSAGE} Its triggers are the check's events.` }];
      case "set_manual":
        return [{ path: at, message: `${LOCKED_MESSAGE} A check cannot be started by hand.` }];
      case "rename":
        return [
          {
            path: at,
            message: `${LOCKED_MESSAGE} A system check keeps its name and description.`,
          },
        ];
      default:
        return [];
    }
  });
}

/** The actor's workspace and role; fails when they are not a member of it. */
export const memberOf = Effect.fnUntraced(function* (
  store: WorkflowAdminStoreService,
  actor: WorkflowActor,
) {
  const workspaceId = actor.activeWorkspaceId;

  if (!workspaceId) return yield* new NoActiveWorkspace({ message: "Choose a workspace first." });

  const role = yield* store.role(workspaceId, actor.userId);

  if (!role)
    return yield* new NoActiveWorkspace({ message: "You are not a member of this workspace." });

  return { workspaceId, role };
});

/** The workflow with the actor's rights; not found outside their workspace. */
export const accessOf = Effect.fnUntraced(function* (
  store: WorkflowAdminStoreService,
  actor: WorkflowActor,
  id: string,
) {
  const { workspaceId, role } = yield* memberOf(store, actor);
  const workflow = yield* store.workflow(workspaceId, id);

  if (!workflow) return yield* notFound();

  const canEdit = workflow.ownerKind === "workspace" || role === "owner" || role === "admin";

  return { workflow, workspaceId, role, canEdit } satisfies WorkflowAccess;
});

/** As `accessOf`, refused when the actor may not change the workflow. */
export const editableOf = Effect.fnUntraced(function* (
  store: WorkflowAdminStoreService,
  actor: WorkflowActor,
  id: string,
) {
  const found = yield* accessOf(store, actor, id);

  if (!found.canEdit) return yield* forbiddenSystem();

  return found;
});

/** The editor chat's caller: the member, with their name and email. */
export const editorCallerOf = Effect.fnUntraced(function* (
  store: WorkflowAdminStoreService,
  actor: WorkflowActor,
  workspaceId: string,
  workflowId: string,
) {
  let name = actor.name;
  let email = actor.email;

  if (name === undefined || email === undefined) {
    const person = (yield* store.users([actor.userId])).get(actor.userId);

    name = person?.name ?? "";
    email = person?.email ?? "";
  }

  return { id: actor.userId, name, email, workspaceId, workflowId } satisfies EditorCaller;
});

/** The workflow's active version, or null when it has none. */
export const activeVersionOf = (store: WorkflowAdminStoreService, workflow: AdminWorkflow) =>
  workflow.activeVersionId
    ? store.version(workflow.id, workflow.activeVersionId)
    : Effect.succeed(null);
