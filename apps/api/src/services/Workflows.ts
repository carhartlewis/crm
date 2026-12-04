import { codeStorage } from "@comp/core/code-storage";
import {
  AgentUnavailable,
  Forbidden,
  Invalid,
  NoActiveWorkspace,
  NotFound,
  type WorkflowDetail,
  WorkflowProblems,
} from "@comp/core/api";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { BUILTIN_STEP_KEY, type CheckId, checkIdOf, HUB_CHECK_IDS } from "@comp/workflows/checks";
import type { Problem, WorkflowDefinition } from "@comp/workflows/definition";
import type { JsonObject, JsonValue } from "@comp/workflows/json";
import { MAX_DRAFT_CHECKPOINTS } from "@comp/workflows/model";
import {
  LOCKED_MESSAGE,
  lockedProblems,
  matchPresetTriggers,
  updatePlan,
  type WorkflowPreset,
} from "@comp/workflows/presets";
import { whatChangedProblem } from "@comp/workflows/rules";
import { Context, Duration, Effect, Layer, Option, Redacted, Result } from "effect";
import { AppConfig } from "../config.ts";
import { proxiedSession } from "./Chats.ts";
import { Hub, type HubService } from "./hub/Hub.ts";
import { Postgres } from "./Postgres.ts";
import { presetByKey } from "./system-presets.ts";
import { WorkflowEngine, type WorkflowEngineService } from "./WorkflowEngine.ts";
import { NOT_RUNNABLE_MESSAGE } from "./workflow-engine.ts";
import type {
  AdminItem,
  AdminRun,
  AdminStep,
  AdminVersion,
  AdminWorkflow,
  MemberRole,
  WorkflowAdminStore,
} from "./workflow-admin-store.ts";
import { pgWorkflowAdminStore } from "./workflow-admin-store-pg.ts";
import { backfillDraftColumns } from "./workflow-draft-columns.ts";
import { canPublishWrites, checkGrants } from "./workflow-grants.ts";
import { definitionJson } from "./workflow-store.ts";
import {
  applyDraftOps,
  compareDefinitions,
  type Comparison,
  type DraftOp,
  draftOf,
  draftProblems,
  graphOf,
  draftVersionOf,
  sameDefinition,
  workflowDescriptionProblem,
  workflowNameProblem,
} from "./workflow-draft.ts";
import { agentDown, call, type CreateDraftInput, createWorkflowDraft } from "./workflow-create.ts";
import {
  type EditorCaller,
  eveWorkflowEditorAgent,
  type WorkflowEditorAgent,
} from "./workflow-editor-agent.ts";

export { type CreateDraftInput, createWorkflowDraft } from "./workflow-create.ts";

/**
 * Workflows for members and the `workflows` agent (spec 5.4, 6, 8): drafts, publishing, versions,
 * Compare and Reset to default, status, runs and the editor chat. The engine (`WorkflowEngine`)
 * runs what this service starts.
 *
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

export type StatusAction = "pause" | "resume" | "archive";

/** A run as the `workflows` agent reads it (`get_run`). */
export interface AgentRunView {
  readonly id: string;
  readonly status: string;
  readonly triggerType: string;
  readonly error: string | null;
  readonly skippedReason: string | null;
  readonly steps: readonly {
    readonly key: string;
    readonly name: string;
    readonly status: string;
    readonly error: string | null;
    readonly log: string | null;
    readonly output: JsonValue | null;
    readonly wouldDo: JsonValue | null;
    /** An `each` step's batches; left out for other steps (the contract's `items?`). */
    readonly items?: {
      readonly succeeded: number;
      readonly failed: number;
      readonly total: number;
    };
  }[];
}

export interface WorkflowsDeps {
  readonly store: WorkflowAdminStore;
  readonly engine: Pick<WorkflowEngineService, "startRun" | "cancelRun">;
  /** The `workflows` agent; null when the API has no agent secret. */
  readonly agent: WorkflowEditorAgent | null;
  readonly newId: (
    kind: "workflow_version" | "workflow_trigger" | "workflow_draft_checkpoint" | "workflow_chat",
  ) => string;
  readonly now: () => Date;
  /** Waits between reads of a run the agent waits for. */
  readonly sleep: (ms: number) => Effect.Effect<void>;
  /** After a check's resume commits: its held deliveries run and it reconciles (ADR 0057). */
  readonly checks: Pick<HubService, "resumed">;
}

const FINISHED = new Set(["succeeded", "failed", "canceled"]);

/** The most an agent read of a step's output carries. */
export const AGENT_OUTPUT_LIMIT = 8 * 1024;

/** The longest the agent may hold a run read open. */
export const MAX_WAIT_SECONDS = 120;

const notFound = () => new NotFound({ message: "Workflow not found" });

const forbiddenSystem = () =>
  new Forbidden({
    message: "Only an owner or an admin can change a system workflow.",
  });

const iso = (date: Date | null) => (date ? date.toISOString() : null);

/** A change to a check's locked parts (ADR 0057): `problems` carry `locked`. */
const lockedFailure = (problems: readonly Problem[]) =>
  new WorkflowProblems({
    message: LOCKED_MESSAGE,
    problems: problems.map(({ path, message }) => ({ path, message })),
    locked: true,
  });

/** What a check refuses outright (ADR 0057). */
const checkRefusal = (path: string, message: string) =>
  lockedFailure([{ path, message: `${LOCKED_MESSAGE} ${message}` }]);

/** The check a workflow is, or null. */
const checkOf = (workflow: Pick<AdminWorkflow, "ownerKind" | "presetKey">): CheckId | null =>
  workflow.ownerKind === "system" ? checkIdOf(workflow.presetKey) : null;

/** The preset whose locked parts a draft must keep: a check's, or none (no built-in step). */
const lockedPresetOf = (workflow: Pick<AdminWorkflow, "ownerKind" | "presetKey">) =>
  checkOf(workflow) && workflow.presetKey ? presetByKey(workflow.presetKey) : null;

/**
 * The operations that touch a check's locked parts by name: its built-in step, its triggers, its
 * manual input and its name. Refused before they apply, so the refusal says `locked` whatever
 * else the result would break.
 */
function lockedOps(ops: readonly DraftOp[]): Problem[] {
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

/** A check's listener, whose deliveries pause and resume with it; null for the scan check. */
const listenerOf = (check: CheckId) => HUB_CHECK_IDS.find((id) => id === check) ?? null;

/** A step's output for the agent: whole when small, else its first 8 KB as text. */
export function agentOutput(output: JsonValue | null): JsonValue | null {
  if (output === null) return null;

  const text = JSON.stringify(output);

  return text.length <= AGENT_OUTPUT_LIMIT
    ? output
    : `${text.slice(0, AGENT_OUTPUT_LIMIT)}… (cut at ${AGENT_OUTPUT_LIMIT / 1024} KB)`;
}

/** The engine's run view of a definition, so preset trigger matching works for any definition. */
const asPreset = (definition: WorkflowDefinition): WorkflowPreset => ({
  key: "",
  version: 0,
  name: "",
  description: "",
  concurrency: 0,
  definition,
});

/** A newer preset version for a changed system workflow, or null. */
function presetUpdateOf(workflow: AdminWorkflow): number | null {
  const preset = workflow.presetKey ? presetByKey(workflow.presetKey) : null;

  if (!preset || workflow.ownerKind !== "system" || workflow.customizedAt === null) return null;

  return (workflow.presetVersion ?? 0) < preset.version ? preset.version : null;
}

/** A version row as the versions list shows it. */
function versionSummary(
  version: AdminVersion,
  workflow: AdminWorkflow,
  names: ReadonlyMap<string, { readonly name: string }>,
) {
  return {
    id: version.id,
    revision: version.revision,
    source: version.source,
    publishedBy: version.publishedBy,
    publishedByName: version.publishedBy ? (names.get(version.publishedBy)?.name ?? null) : null,
    note: version.note,
    createdAt: version.createdAt.toISOString(),
    active: version.id === workflow.activeVersionId,
  };
}

/** The typed error for a run the engine refused to start. */
function refusedRun(reason: string, message: string): WorkflowFailure {
  if (reason === "not_found") return notFound();

  if (reason === "unavailable") return new AgentUnavailable({ message });

  if (reason === "not_runnable") return new Invalid({ message: NOT_RUNNABLE_MESSAGE });

  return new Invalid({
    message: reason === "not_published" ? "Publish the workflow before you run it." : message,
  });
}

/** A run with its steps as the agent reads it; `items` counts an `each` step's batches. */
function agentRunView(
  run: AdminRun,
  steps: readonly AdminStep[],
  items: readonly AdminItem[],
): AgentRunView {
  return {
    id: run.id,
    status: run.status,
    triggerType: run.triggerType,
    error: run.error,
    skippedReason: run.skippedReason,
    steps: steps.map((step) => {
      const mine = items.filter((item) => item.nodeKey === step.nodeKey);

      const view = {
        key: step.nodeKey,
        name: step.nodeName,
        status: step.status,
        error: step.error,
        log: step.log,
        output: agentOutput(step.output),
        wouldDo: step.wouldDo,
      };

      // The agent decodes `items` as an optional key: a null there would fail every run read.
      return mine.length === 0
        ? view
        : {
            ...view,
            items: {
              succeeded: mine.filter((item) => item.status === "succeeded").length,
              failed: mine.filter((item) => item.status === "failed").length,
              total: mine.length,
            },
          };
    }),
  };
}

export function makeWorkflows(deps: WorkflowsDeps) {
  const { store } = deps;

  /** The actor's workspace and role; fails when they are not a member of it. */
  const member = (actor: WorkflowActor) =>
    Effect.gen(function* () {
      const workspaceId = actor.activeWorkspaceId;

      if (!workspaceId)
        return yield* new NoActiveWorkspace({ message: "Choose a workspace first." });

      const role = yield* call("role", () => store.role(workspaceId, actor.userId));

      if (!role)
        return yield* new NoActiveWorkspace({ message: "You are not a member of this workspace." });

      return { workspaceId, role };
    });

  const access = (actor: WorkflowActor, id: string) =>
    Effect.gen(function* () {
      const { workspaceId, role } = yield* member(actor);
      const workflow = yield* call("read", () => store.workflow(workspaceId, id));

      if (!workflow) return yield* notFound();

      const canEdit = workflow.ownerKind === "workspace" || role === "owner" || role === "admin";

      return { workflow, workspaceId, role, canEdit } satisfies WorkflowAccess;
    });

  const editable = (actor: WorkflowActor, id: string) =>
    Effect.gen(function* () {
      const found = yield* access(actor, id);

      if (!found.canEdit) return yield* forbiddenSystem();

      return found;
    });

  /** The editor chat's caller: the member, with their name and email. */
  const editorCaller = (actor: WorkflowActor, workspaceId: string, workflowId: string) =>
    Effect.gen(function* () {
      let name = actor.name;
      let email = actor.email;

      if (name === undefined || email === undefined) {
        const person = (yield* call("user", () => store.users([actor.userId]))).get(actor.userId);

        name = person?.name ?? "";
        email = person?.email ?? "";
      }

      return { id: actor.userId, name, email, workspaceId, workflowId } satisfies EditorCaller;
    });

  const activeVersion = (workflow: AdminWorkflow) =>
    workflow.activeVersionId
      ? call("version", () => store.version(workflow.id, workflow.activeVersionId ?? ""))
      : Effect.succeed(null);

  const detail = (found: WorkflowAccess) =>
    Effect.gen(function* () {
      const { workflow } = found;
      const draft = draftOf(workflow.draftDefinition);
      const active = yield* activeVersion(workflow);
      const activeDefinition = active ? draftOf(active.definition) : null;

      return {
        id: workflow.id,
        name: workflow.name,
        description: workflow.description,
        status: workflow.status,
        suspendedReason: workflow.suspendedReason,
        system: workflow.ownerKind === "system",
        presetKey: workflow.presetKey,
        presetVersion: workflow.presetVersion,
        presetUpdate: presetUpdateOf(workflow),
        customized: workflow.customizedAt !== null,
        canEdit: found.canEdit,
        activeRevision: active?.revision ?? null,
        draftDiffers: activeDefinition === null || !sameDefinition(draft, activeDefinition),
        draftVersion: draftVersionOf(workflow.draftDefinition),
        draftRevision: workflow.draftRevision,
        definition: graphOf(draft),
        problems: draftProblems(draft).map(({ path, message }) => ({ path, message })),
      } satisfies WorkflowDetail;
    });

  /** Moves the workflow's status; a workflow already there gets a write the shape shows. */
  const setStatus = (actor: WorkflowActor, id: string, action: StatusAction) =>
    Effect.gen(function* () {
      const { workflow, workspaceId } = yield* editable(actor, id);
      const target = action === "pause" ? "paused" : action === "resume" ? "active" : "archived";
      const check = checkOf(workflow);

      if (check && action === "archive")
        return yield* checkRefusal(
          "status",
          "A system check cannot be archived. Pause it instead.",
        );

      const listener = check ? listenerOf(check) : null;

      if (action !== "archive" && workflow.activeVersionId === null)
        return yield* new Invalid({ message: "Publish the workflow first." });

      if (workflow.status === target && (action !== "resume" || !workflow.suspendedReason))
        return {
          txid: (yield* call("status", () => store.updateWorkflow(workspaceId, id, {}))).txid,
        };

      const from =
        action === "pause"
          ? (["active"] as const)
          : action === "resume"
            ? (["active", "paused", "archived"] as const)
            : (["draft", "active", "paused"] as const);

      const written = yield* call("status", () =>
        store.updateWorkflow(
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
        ),
      );

      if (written.changed && check && action === "resume")
        yield* Effect.promise(() => deps.checks.resumed(workspaceId, check));

      if (!written.changed)
        return yield* new Invalid({
          message:
            action === "pause"
              ? "Only an active workflow can be paused."
              : "The workflow changed. Try again.",
        });

      return { txid: written.txid };
    });

  const runOf = (found: WorkflowAccess, runId: string) =>
    Effect.gen(function* () {
      const run = yield* call("run", () => store.run(found.workspaceId, runId));

      if (!run || run.workflowId !== found.workflow.id)
        return yield* new NotFound({ message: "Run not found" });

      return run;
    });

  return {
    access,

    create: (actor: WorkflowActor, input: CreateDraftInput) =>
      Effect.gen(function* () {
        const { workspaceId } = yield* member(actor);
        const caller = yield* editorCaller(actor, workspaceId, input.id);

        return yield* createWorkflowDraft(
          deps,
          { userId: actor.userId, workspaceId, name: caller.name, email: caller.email },
          input,
        );
      }),

    get: (actor: WorkflowActor, id: string) => Effect.flatMap(access(actor, id), detail),

    stepCode: (actor: WorkflowActor, id: string, key: string) =>
      Effect.gen(function* () {
        const { workflow } = yield* access(actor, id);
        const node = draftOf(workflow.draftDefinition).nodes.find((entry) => entry.key === key);

        if (!node) return yield* new NotFound({ message: "Step not found" });

        const [graphNode] = graphOf({ nodes: [node], edges: [], triggers: [], manual: null }).nodes;

        return { key, code: node.code, node: graphNode };
      }),

    update: (
      actor: WorkflowActor,
      id: string,
      patch: { readonly name?: string | undefined; readonly description?: string | undefined },
    ) =>
      Effect.gen(function* () {
        const { workspaceId, workflow } = yield* editable(actor, id);

        if (checkOf(workflow) && (patch.name !== undefined || patch.description !== undefined))
          return yield* checkRefusal("name", "A system check keeps its name and description.");

        const name = patch.name?.trim();
        const description = patch.description?.trim();

        const problem =
          (name === undefined ? null : workflowNameProblem(name)) ??
          (description === undefined ? null : workflowDescriptionProblem(description));

        if (problem) return yield* new Invalid({ message: problem });

        const written = yield* call("update", () =>
          store.updateWorkflow(workspaceId, id, { name, description }),
        );

        return { txid: written.txid };
      }),

    /** The agent's draft operations, with an undo checkpoint; the problems left to publish. */
    editDraft: (actor: WorkflowActor, id: string, ops: readonly DraftOp[]) =>
      Effect.gen(function* () {
        const { workspaceId, workflow } = yield* editable(actor, id);

        if (workflow.status === "archived")
          return yield* new Invalid({ message: "Restore the workflow before you change it." });

        const touched = checkOf(workflow) ? lockedOps(ops) : [];

        if (touched.length > 0) return yield* lockedFailure(touched);

        let problems: readonly Problem[] = [];

        const written = yield* call("draft", () =>
          store.editDraft<{ readonly problems: readonly Problem[]; readonly locked: boolean }>(
            workspaceId,
            id,
            { id: deps.newId("workflow_draft_checkpoint"), createdBy: actor.userId },
            MAX_DRAFT_CHECKPOINTS,
            (locked) => {
              const edit = applyDraftOps(draftOf(locked.draftDefinition), ops);

              if (!edit.ok) return { ok: false, error: { problems: edit.problems, locked: false } };

              const lockedParts = [
                ...lockedProblems(edit.definition, lockedPresetOf(locked)),
                ...(edit.rename && checkOf(locked)
                  ? [
                      {
                        path: "name",
                        message: `${LOCKED_MESSAGE} A system check keeps its name and description.`,
                      },
                    ]
                  : []),
              ];

              if (lockedParts.length > 0)
                return { ok: false, error: { problems: lockedParts, locked: true } };

              problems = draftProblems(edit.definition);

              return {
                ok: true,
                draft: definitionJson(edit.definition),
                label: edit.label,
                rename: edit.rename,
              };
            },
          ),
        );

        if (!written) return yield* notFound();

        if (!written.ok)
          return yield* written.error.locked
            ? lockedFailure(written.error.problems)
            : new WorkflowProblems({
                message: "The draft was not changed.",
                problems: written.error.problems.map(({ path, message }) => ({ path, message })),
              });

        return { txid: written.txid, problems };
      }),

    undoDraft: (actor: WorkflowActor, id: string) =>
      Effect.gen(function* () {
        const { workspaceId, workflow } = yield* editable(actor, id);

        if (workflow.status === "archived")
          return yield* new Invalid({ message: "Restore the workflow before you change it." });

        const undone = yield* call("undo", () => store.undoDraft(workspaceId, id));

        if (!undone) return yield* new Invalid({ message: "There is nothing to undo." });

        return undone;
      }),

    /**
     * Publishes the draft. `reviewed` names the draft the member reviewed: `draftVersion` of the
     * detail or the agent's workflow read, or the synced `draftRevision` (ADR 0042). A draft that
     * changed since is refused.
     */
    publish: (
      actor: WorkflowActor,
      id: string,
      note: string,
      reviewed: {
        readonly draftVersion?: string | null | undefined;
        readonly draftRevision?: number | null | undefined;
      } = {},
    ) =>
      Effect.gen(function* () {
        const { workspaceId, role } = yield* editable(actor, id);
        const noteProblem = whatChangedProblem(note);

        if (noteProblem) return yield* new Invalid({ message: noteProblem });

        // App grants name connections (spec 9.1.4); checked against the locked draft below.
        const grantable = yield* call("connections", () => store.connections(workspaceId));
        const versionId = deps.newId("workflow_version");
        const now = deps.now();

        const written = yield* call("publish", () =>
          store.publish<WorkflowFailure>(workspaceId, id, (locked, triggers) => {
            if (locked.status === "archived")
              return {
                ok: false,
                error: new Invalid({ message: "Restore the workflow before you publish it." }),
              };

            const { draftVersion, draftRevision } = reviewed;

            if (
              (draftVersion !== undefined &&
                draftVersion !== null &&
                draftVersionOf(locked.draftDefinition) !== draftVersion) ||
              (draftRevision !== undefined &&
                draftRevision !== null &&
                locked.draftRevision !== draftRevision)
            )
              return {
                ok: false,
                error: new Invalid({
                  message:
                    "The draft changed since you reviewed it. Review the changes again, then publish.",
                }),
              };

            const draft = draftOf(locked.draftDefinition);
            const lockedParts = lockedProblems(draft, lockedPresetOf(locked));

            if (lockedParts.length > 0) return { ok: false, error: lockedFailure(lockedParts) };

            const grants = checkGrants(draft, grantable);
            const problems = [...draftProblems(draft), ...grants.problems];

            if (problems.length > 0)
              return {
                ok: false,
                error: new WorkflowProblems({
                  message: "Fix these before you publish.",
                  problems: problems.map(({ path, message }) => ({ path, message })),
                }),
              };

            if (grants.writes !== null && !canPublishWrites(role))
              return {
                ok: false,
                error: new Forbidden({
                  message: `Only an owner or an admin can publish a step that makes changes through ${grants.writes}.`,
                }),
              };

            return {
              ok: true,
              plan: {
                version: {
                  id: versionId,
                  definition: definitionJson(draft),
                  source: "member",
                  publishedBy: actor.userId,
                  note: note.trim(),
                },
                patch: {
                  status: locked.status === "paused" ? "paused" : "active",
                  // A member's publish of a system workflow stops preset updates (spec 5.4).
                  customizedAt: locked.ownerKind === "system" ? now : undefined,
                },
                triggers: matchPresetTriggers(triggers, asPreset(draft), locked, {
                  newId: () => deps.newId("workflow_trigger"),
                  now,
                }),
              },
            };
          }),
        );

        if (!written) return yield* notFound();

        if (!written.ok) return yield* written.error;

        return { txid: written.txid, revision: written.value.revision };
      }),

    versions: (actor: WorkflowActor, id: string) =>
      Effect.gen(function* () {
        const { workflow } = yield* access(actor, id);
        const versions = yield* call("versions", () => store.versions(id));

        const names = yield* call("versions", () =>
          store.users(
            versions.flatMap((version) => (version.publishedBy ? [version.publishedBy] : [])),
          ),
        );

        return versions.map((version) => versionSummary(version, workflow, names));
      }),

    version: (actor: WorkflowActor, id: string, versionId: string) =>
      Effect.gen(function* () {
        const { workflow } = yield* access(actor, id);
        const version = yield* call("version", () => store.version(id, versionId));

        if (!version || version.source === "preview")
          return yield* new NotFound({ message: "Version not found" });

        const names = yield* call("version", () =>
          store.users(version.publishedBy ? [version.publishedBy] : []),
        );

        return {
          ...versionSummary(version, workflow, names),
          definition: graphOf(draftOf(version.definition)),
        };
      }),

    restoreVersion: (actor: WorkflowActor, id: string, versionId: string) =>
      Effect.gen(function* () {
        const { workspaceId, workflow } = yield* editable(actor, id);
        const version = yield* call("restore", () => store.version(id, versionId));

        if (!version || version.source === "preview")
          return yield* new NotFound({ message: "Version not found" });

        const lockedParts = lockedProblems(draftOf(version.definition), lockedPresetOf(workflow));

        if (lockedParts.length > 0) return yield* lockedFailure(lockedParts);

        const written = yield* call("restore", () =>
          store.editDraft<never>(
            workspaceId,
            id,
            { id: deps.newId("workflow_draft_checkpoint"), createdBy: actor.userId },
            MAX_DRAFT_CHECKPOINTS,
            () => ({
              ok: true,
              draft: definitionJson(draftOf(version.definition)),
              label: `Restored version ${version.revision}`,
            }),
          ),
        );

        if (!written?.ok) return yield* notFound();

        return { txid: written.txid };
      }),

    compare: (actor: WorkflowActor, id: string, against: "draft" | "active") =>
      Effect.gen(function* () {
        const { workflow } = yield* access(actor, id);
        const preset = workflow.presetKey ? presetByKey(workflow.presetKey) : null;

        if (workflow.ownerKind !== "system" || !preset)
          return yield* new Invalid({
            message: "Only a system workflow has a default to compare.",
          });

        let definition = draftOf(workflow.draftDefinition);

        if (against === "active") {
          const active = yield* activeVersion(workflow);

          if (!active)
            return yield* new Invalid({ message: "The workflow has no active version." });

          definition = draftOf(active.definition);
        }

        const comparison: Comparison = compareDefinitions(definition, preset.definition);

        return {
          presetKey: preset.key,
          presetVersion: preset.version,
          against,
          ...comparison,
          steps: [...comparison.steps],
        };
      }),

    reset: (actor: WorkflowActor, id: string) =>
      Effect.gen(function* () {
        const { workspaceId, workflow, role } = yield* access(actor, id);
        const preset = workflow.presetKey ? presetByKey(workflow.presetKey) : null;

        if (workflow.ownerKind !== "system" || !preset)
          return yield* new Invalid({ message: "Only a system workflow can be reset to default." });

        if (role !== "owner" && role !== "admin") return yield* forbiddenSystem();

        const now = deps.now();

        const written = yield* call("reset", () =>
          store.publish<WorkflowFailure>(workspaceId, id, (locked, triggers) => {
            const plan = updatePlan(
              {
                id: locked.id,
                workspaceId: locked.workspaceId,
                presetKey: locked.presetKey,
                presetVersion: locked.presetVersion,
                customizedAt: locked.customizedAt,
                status: locked.status,
              },
              preset,
              0,
              triggers,
              {
                newId: (kind) =>
                  deps.newId(kind === "workflowTrigger" ? "workflow_trigger" : "workflow_version"),
                now,
              },
              true,
            );

            if (!plan)
              return {
                ok: false,
                error: new Invalid({ message: "Restore the workflow before you reset it." }),
              };

            return {
              ok: true,
              plan: {
                version: {
                  id: plan.version.id,
                  definition: definitionJson(preset.definition),
                  source: "preset_reset",
                  publishedBy: null,
                  note: plan.version.note,
                },
                patch: {
                  status: locked.status === "paused" ? "paused" : "active",
                  customizedAt: null,
                  draftDefinition: definitionJson(preset.definition),
                  presetVersion: preset.version,
                  concurrency: preset.concurrency,
                },
                triggers: plan.triggers,
              },
            };
          }),
        );

        if (!written) return yield* notFound();

        if (!written.ok) return yield* written.error;

        return { txid: written.txid };
      }),

    setStatus,

    /**
     * The most records one `fill-field` run fills: its active version's `each` step's `maxItems`,
     * else the preset's (spec 9.1).
     */
    fillLimit: (workspaceId: string) =>
      Effect.gen(function* () {
        const preset = presetByKey("fill-field");

        const workflow = yield* call("fill limit", () =>
          store.presetWorkflow(workspaceId, "fill-field"),
        );

        const active = workflow ? yield* activeVersion(workflow) : null;
        const definition = active ? draftOf(active.definition) : preset?.definition;
        const step = definition?.nodes.find((node) => node.each !== null);

        return step?.each?.maxItems ?? 2000;
      }),

    bulk: (actor: WorkflowActor, action: StatusAction, ids: readonly string[]) =>
      Effect.gen(function* () {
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
      }),

    run: (
      actor: WorkflowActor,
      id: string,
      input: {
        readonly requestKey: string;
        readonly input?: JsonObject | undefined;
      },
    ) =>
      Effect.gen(function* () {
        const { workflow, workspaceId } = yield* access(actor, id);

        if (checkOf(workflow)) return yield* new Invalid({ message: NOT_RUNNABLE_MESSAGE });

        if (workflow.status === "archived")
          return yield* new Invalid({ message: "Restore the workflow before you run it." });

        return yield* deps.engine
          .startRun({
            workspaceId,
            workflowId: id,
            kind: "manual",
            input: input.input ?? null,
            requestKey: `run:${actor.userId}:${input.requestKey}`,
            startedBy: actor.userId,
          })
          .pipe(Effect.mapError((refused) => refusedRun(refused.reason, refused.message)));
      }),

    preview: (actor: WorkflowActor, id: string, input?: JsonObject) =>
      Effect.gen(function* () {
        const { workspaceId } = yield* editable(actor, id);

        return yield* deps.engine
          .startRun({
            workspaceId,
            workflowId: id,
            kind: "preview",
            input: input ?? null,
            startedBy: actor.userId,
          })
          .pipe(Effect.mapError((refused) => refusedRun(refused.reason, refused.message)));
      }),

    cancelRun: (actor: WorkflowActor, id: string, runId: string) =>
      Effect.gen(function* () {
        const found = yield* access(actor, id);
        const run = yield* runOf(found, runId);

        if (!found.canEdit && run.startedBy !== actor.userId)
          return yield* new Forbidden({
            message: "Only the member who started this run, or an owner or admin, can stop it.",
          });

        return yield* deps.engine.cancelRun(runId, found.workspaceId);
      }),

    runDetail: (actor: WorkflowActor, id: string, runId: string) =>
      Effect.gen(function* () {
        const found = yield* access(actor, id);
        const run = yield* runOf(found, runId);
        const steps = yield* call("run", () => store.steps(runId));
        const items = yield* call("run", () => store.items(runId));

        return {
          id: run.id,
          workflowId: run.workflowId,
          versionId: run.versionId,
          status: run.status,
          triggerType: run.triggerType,
          input: run.input,
          error: run.error,
          skippedReason: run.skippedReason,
          startedBy: run.startedBy,
          subjectKind: run.subjectKind,
          subjectId: run.subjectId,
          createdAt: run.createdAt.toISOString(),
          startedAt: iso(run.startedAt),
          finishedAt: iso(run.finishedAt),
          steps: steps.map((step) => ({
            key: step.nodeKey,
            name: step.nodeName,
            status: step.status,
            output: step.output,
            error: step.error,
            wouldDo: step.wouldDo,
            log: step.log,
            resumeState: step.resumeState,
            resumeAt: iso(step.resumeAt),
            attempt: step.attempt,
            sessionId: step.eveSessionId,
            startedAt: iso(step.startedAt),
            finishedAt: iso(step.finishedAt),
            items: items
              .filter((item) => item.nodeKey === step.nodeKey)
              .map((item) => ({
                index: item.index,
                status: item.status,
                items: item.items,
                output: item.output,
                error: item.error,
                startedAt: iso(item.startedAt),
                finishedAt: iso(item.finishedAt),
              })),
          })),
        };
      }),

    /**
     * A run for the agent, held open up to `waitSeconds` until it finishes (a server-side wait,
     * so neither the agent nor the browser polls). `runId` null reads the newest run.
     */
    agentRun: (
      actor: WorkflowActor,
      id: string,
      target: { readonly runId: string } | { readonly latest: true; readonly preview: boolean },
      waitSeconds: number,
    ) =>
      Effect.gen(function* () {
        const found = yield* access(actor, id);

        const deadline =
          deps.now().getTime() + Math.min(Math.max(waitSeconds, 0), MAX_WAIT_SECONDS) * 1000;

        const read = () =>
          "runId" in target
            ? runOf(found, target.runId)
            : Effect.flatMap(
                call("run", () => store.latestRun(id, target.preview)),
                (run) =>
                  run ? Effect.succeed(run) : Effect.fail(new NotFound({ message: "No run yet" })),
              );

        let run = yield* read();

        for (;;) {
          const left = deadline - deps.now().getTime();

          if (FINISHED.has(run.status) || left <= 0) break;

          yield* deps.sleep(Math.min(1000, left));
          run = yield* read();
        }

        const steps = yield* call("run", () => store.steps(run.id));
        const items = yield* call("run", () => store.items(run.id));

        return agentRunView(run, steps, items);
      }),

    subjectRuns: (actor: WorkflowActor, kind: string, subjectId: string) =>
      Effect.gen(function* () {
        const { workspaceId } = yield* member(actor);

        const runs = yield* call("subject runs", () =>
          store.subjectRuns(workspaceId, kind, subjectId, 100),
        );

        return runs.map((run) => ({
          id: run.id,
          workflowId: run.workflowId,
          workflowName: run.workflowName,
          status: run.status,
          triggerType: run.triggerType,
          error: run.error,
          skippedReason: run.skippedReason,
          createdAt: run.createdAt.toISOString(),
          finishedAt: iso(run.finishedAt),
        }));
      }),

    /** The member's editor chat: its session (made on first open) and its saved events. */
    chat: (actor: WorkflowActor, id: string) =>
      Effect.gen(function* () {
        const { workspaceId } = yield* access(actor, id);
        const agent = deps.agent;

        if (!agent) return yield* agentDown();

        const caller = yield* editorCaller(actor, workspaceId, id);
        let sessionId = yield* call("chat", () => store.chatSession(id, actor.userId));

        if (!sessionId) {
          const started = yield* Effect.tryPromise({
            try: () => agent.startSession(caller, null),
            catch: () => agentDown(),
          });

          sessionId = yield* call("chat", () =>
            store.saveChatSession({
              id: deps.newId("workflow_chat"),
              workspaceId,
              workflowId: id,
              userId: actor.userId,
              sessionId: started,
            }),
          );
        }

        let session = sessionId;

        let history = yield* Effect.tryPromise({
          try: () => agent.readEvents(caller, session, 0),
          catch: () => agentDown(),
        });

        // The session ended (eve's idle timeout) or expired, and takes no more messages: the chat
        // moves to a new one, so the member can go on.
        if (history.ended) {
          const ended = session;

          const started = yield* Effect.tryPromise({
            try: () => agent.startSession(caller, null),
            catch: () => agentDown(),
          });

          session = yield* call("chat", () =>
            store.replaceChatSession(id, actor.userId, ended, started),
          );

          const current = session;

          history = yield* Effect.tryPromise({
            try: () => agent.readEvents(caller, current, 0),
            catch: () => agentDown(),
          });
        }

        return {
          session: { sessionId: session, streamIndex: history.streamIndex },
          events: [...history.events],
        };
      }),

    /**
     * The browser proxy: forwards `path` when the member may read the workflow and the path names
     * their own chat session (never session creation, end or reset). Not found otherwise.
     */
    forward: (actor: WorkflowActor, id: string, path: string, request: Request) =>
      Effect.gen(function* () {
        const { workspaceId } = yield* access(actor, id);
        const sessionId = yield* call("forward", () => store.chatSession(id, actor.userId));

        if (!sessionId || proxiedSession(path) !== sessionId)
          return yield* new NotFound({ message: "Chat not found" });

        const agent = deps.agent;

        if (!agent) return yield* agentDown();

        const caller = yield* editorCaller(actor, workspaceId, id);

        return yield* Effect.tryPromise({
          try: () => agent.forward(caller, path, request),
          catch: () => agentDown(),
        });
      }),
  };
}

export type WorkflowsService = ReturnType<typeof makeWorkflows>;

export class Workflows extends Context.Service<Workflows, WorkflowsService>()(
  "@comp/api/services/Workflows",
) {
  static readonly layer = Layer.effect(
    Workflows,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const pool = yield* Postgres;
      const engine = yield* WorkflowEngine;
      const hub = yield* Hub;

      // Once, off the start path: rows from before the synced draft columns (ADR 0042).
      yield* Effect.promise(() => backfillDraftColumns(pool)).pipe(
        Effect.tap((count) =>
          count > 0
            ? Effect.logInfo(`workflows: derived the draft columns of ${count} rows`)
            : Effect.void,
        ),
        Effect.catchCause((cause) =>
          Effect.logError("workflows: deriving the draft columns failed", cause),
        ),
        Effect.forkScoped,
      );

      return makeWorkflows({
        store: pgWorkflowAdminStore(
          pool,
          codeStorage(process.env["PIERRE_ORG"], process.env["PIERRE_PRIVATE_KEY"]),
        ),
        engine,
        agent: Option.match(config.agentProxySecret, {
          onNone: () => null,
          onSome: (secret) =>
            eveWorkflowEditorAgent(config.workflowsAgentUrl, Redacted.value(secret)),
        }),
        newId: (kind) => createId(ID_PREFIXES[kind]),
        now: () => new Date(),
        sleep: (ms) => Effect.sleep(Duration.millis(ms)),
        checks: hub,
      });
    }),
  ).pipe(Layer.provide([Postgres.layer, WorkflowEngine.layer, Hub.layer]));
}
