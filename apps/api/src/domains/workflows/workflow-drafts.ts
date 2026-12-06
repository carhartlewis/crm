import { Forbidden, Invalid, WorkflowProblems } from "@comp/core/api";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { Problem, WorkflowDefinition } from "@comp/workflows/definition";
import { MAX_DRAFT_CHECKPOINTS } from "@comp/workflows/model";
import {
  LOCKED_MESSAGE,
  lockedProblems,
  matchPresetTriggers,
  type WorkflowPreset,
} from "@comp/workflows/presets";
import { whatChangedProblem } from "@comp/workflows/rules";
import { Context, DateTime, Effect, Layer } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import {
  checkOf,
  editableOf,
  editorCallerOf,
  lockedFailure,
  lockedOps,
  lockedPresetOf,
  memberOf,
  notFound,
  type WorkflowActor,
  type WorkflowFailure,
} from "./drafts/access.ts";
import { EditorAgent } from "./drafts/editor-agent-adapter.ts";
import { type PublishDecision, WorkflowAdminStore } from "./workflow-admin-store.ts";
import {
  type CreateDraftInput,
  createWorkflowDraft,
  type DraftCreator,
} from "./workflow-create.ts";
import {
  applyDraftOps,
  type DraftOp,
  draftOf,
  draftProblems,
  draftVersionOf,
} from "./workflow-draft.ts";
import { canPublishWrites, checkGrants } from "./workflow-grants.ts";
import { definitionJson } from "./workflow-store.ts";

/**
 * A workflow's draft for members and agents (spec 6, 8): creating one, editing it with undo
 * checkpoints, and publishing it. No engine: `comp__start_workflow` and
 * `comp__schedule_evidence_capture` use it inside the tools the engine itself needs, and
 * `Workflows` delegates to it.
 */

/** The draft a member reviewed before publishing (ADR 0042). */
export interface ReviewedDraft {
  readonly draftVersion?: string | null | undefined;
  readonly draftRevision?: number | null | undefined;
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

const restoreFirst = (what: string) =>
  new Invalid({ message: `Restore the workflow before you ${what} it.` });

/** Whether the draft moved on since the member reviewed it. */
const reviewedStale = (
  reviewed: ReviewedDraft,
  draftDefinition: Parameters<typeof draftVersionOf>[0],
  draftRevision: number,
) =>
  (reviewed.draftVersion !== undefined &&
    reviewed.draftVersion !== null &&
    draftVersionOf(draftDefinition) !== reviewed.draftVersion) ||
  (reviewed.draftRevision !== undefined &&
    reviewed.draftRevision !== null &&
    draftRevision !== reviewed.draftRevision);

export class WorkflowDrafts extends Context.Service<
  WorkflowDrafts,
  {
    /** An empty workspace draft, with the creator's editor chat when there is a message. */
    readonly create: (
      actor: WorkflowActor,
      input: CreateDraftInput,
    ) => Effect.Effect<{ readonly txid: number }, WorkflowFailure>;
    /** `createWorkflowDraft` for a caller whose workspace and name are known. */
    readonly start: (
      caller: DraftCreator,
      input: CreateDraftInput,
    ) => Effect.Effect<{ readonly txid: number }, WorkflowFailure>;
    /** The agent's draft operations, with an undo checkpoint; the problems left to publish. */
    readonly editDraft: (
      actor: WorkflowActor,
      id: string,
      ops: readonly DraftOp[],
    ) => Effect.Effect<
      { readonly txid: number; readonly problems: readonly Problem[] },
      WorkflowFailure
    >;
    /**
     * Publishes the draft. `reviewed` names the draft the member reviewed: `draftVersion` of the
     * detail or the agent's workflow read, or the synced `draftRevision` (ADR 0042). A draft that
     * changed since is refused.
     */
    readonly publish: (
      actor: WorkflowActor,
      id: string,
      note: string,
      reviewed?: ReviewedDraft,
    ) => Effect.Effect<{ readonly txid: number; readonly revision: number }, WorkflowFailure>;
  }
>()("@comp/api/workflows/WorkflowDrafts") {
  /** Needs `WorkflowAdminStore` and `EditorAgent`. */
  static readonly layer = Layer.effect(
    WorkflowDrafts,
    Effect.gen(function* () {
      const store = yield* WorkflowAdminStore;
      const agent = yield* EditorAgent;

      const start = Effect.fn("WorkflowDrafts.start")(function* (
        caller: DraftCreator,
        input: CreateDraftInput,
      ) {
        return yield* createWorkflowDraft(store, agent, caller, input);
      }, dieOnStoreError);

      const create = Effect.fn("WorkflowDrafts.create")(function* (
        actor: WorkflowActor,
        input: CreateDraftInput,
      ) {
        const { workspaceId } = yield* memberOf(store, actor);
        const caller = yield* editorCallerOf(store, actor, workspaceId, input.id);

        return yield* createWorkflowDraft(
          store,
          agent,
          { userId: actor.userId, workspaceId, name: caller.name, email: caller.email },
          input,
        );
      }, dieOnStoreError);

      const editDraft = Effect.fn("WorkflowDrafts.editDraft")(function* (
        actor: WorkflowActor,
        id: string,
        ops: readonly DraftOp[],
      ) {
        const { workspaceId, workflow } = yield* editableOf(store, actor, id);

        if (workflow.status === "archived")
          return yield* new Invalid({ message: "Restore the workflow before you change it." });

        const touched = checkOf(workflow) ? lockedOps(ops) : [];

        if (touched.length > 0) return yield* lockedFailure(touched);

        let problems: readonly Problem[] = [];

        const written = yield* store.editDraft<{
          readonly problems: readonly Problem[];
          readonly locked: boolean;
        }>(
          workspaceId,
          id,
          { id: createId(ID_PREFIXES.workflow_draft_checkpoint), createdBy: actor.userId },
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
      }, dieOnStoreError);

      const publish = Effect.fn("WorkflowDrafts.publish")(function* (
        actor: WorkflowActor,
        id: string,
        note: string,
        reviewed: ReviewedDraft = {},
      ) {
        const { workspaceId, role } = yield* editableOf(store, actor, id);
        const noteProblem = whatChangedProblem(note);

        if (noteProblem) return yield* new Invalid({ message: noteProblem });

        // App grants name connections (spec 9.1.4); checked against the locked draft below.
        const grantable = yield* store.connections(workspaceId);
        const versionId = createId(ID_PREFIXES.workflow_version);
        const now = yield* DateTime.nowAsDate;

        const written = yield* store.publish<WorkflowFailure>(
          workspaceId,
          id,
          (locked, triggers): PublishDecision<WorkflowFailure> => {
            if (locked.status === "archived") return { ok: false, error: restoreFirst("publish") };

            if (reviewedStale(reviewed, locked.draftDefinition, locked.draftRevision))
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
                  newId: () => createId(ID_PREFIXES.workflow_trigger),
                  now,
                }),
              },
            };
          },
        );

        if (!written) return yield* notFound();

        if (!written.ok) return yield* written.error;

        return { txid: written.txid, revision: written.value.revision };
      }, dieOnStoreError);

      return WorkflowDrafts.of({ create, start, editDraft, publish });
    }),
  );
}
