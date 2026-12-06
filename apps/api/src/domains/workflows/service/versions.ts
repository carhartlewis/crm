import { Invalid, NotFound } from "@comp/core/api";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { MAX_DRAFT_CHECKPOINTS } from "@comp/workflows/model";
import { lockedProblems, updatePlan } from "@comp/workflows/presets";
import { DateTime, Effect } from "effect";
import { dieOnStoreError } from "../../../platform/failures.ts";
import {
  accessOf,
  activeVersionOf,
  editableOf,
  forbiddenSystem,
  lockedFailure,
  lockedPresetOf,
  notFound,
  type WorkflowActor,
  type WorkflowFailure,
} from "../drafts/access.ts";
import { presetByKey } from "../system-presets.ts";
import type { PublishDecision, WorkflowAdminStoreService } from "../workflow-admin-store.ts";
import { type Comparison, compareDefinitions, draftOf, graphOf } from "../workflow-draft.ts";
import { definitionJson } from "../workflow-store.ts";
import { versionSummary } from "./views.ts";

/** Versions, Compare and Reset to default (spec 5.4, 6). */
export function versionMethods(store: WorkflowAdminStoreService) {
  const versions = Effect.fn("Workflows.versions")(function* (actor: WorkflowActor, id: string) {
    const { workflow } = yield* accessOf(store, actor, id);
    const rows = yield* store.versions(id);

    const names = yield* store.users(
      rows.flatMap((version) => (version.publishedBy ? [version.publishedBy] : [])),
    );

    return rows.map((version) => versionSummary(version, workflow, names));
  }, dieOnStoreError);

  const version = Effect.fn("Workflows.version")(function* (
    actor: WorkflowActor,
    id: string,
    versionId: string,
  ) {
    const { workflow } = yield* accessOf(store, actor, id);
    const row = yield* store.version(id, versionId);

    if (!row || row.source === "preview")
      return yield* new NotFound({ message: "Version not found" });

    const names = yield* store.users(row.publishedBy ? [row.publishedBy] : []);

    return {
      ...versionSummary(row, workflow, names),
      definition: graphOf(draftOf(row.definition)),
    };
  }, dieOnStoreError);

  const restoreVersion = Effect.fn("Workflows.restoreVersion")(function* (
    actor: WorkflowActor,
    id: string,
    versionId: string,
  ) {
    const { workspaceId, workflow } = yield* editableOf(store, actor, id);
    const row = yield* store.version(id, versionId);

    if (!row || row.source === "preview")
      return yield* new NotFound({ message: "Version not found" });

    const lockedParts = lockedProblems(draftOf(row.definition), lockedPresetOf(workflow));

    if (lockedParts.length > 0) return yield* lockedFailure(lockedParts);

    const written = yield* store.editDraft<never>(
      workspaceId,
      id,
      { id: createId(ID_PREFIXES.workflow_draft_checkpoint), createdBy: actor.userId },
      MAX_DRAFT_CHECKPOINTS,
      () => ({
        ok: true,
        draft: definitionJson(draftOf(row.definition)),
        label: `Restored version ${row.revision}`,
      }),
    );

    if (!written?.ok) return yield* notFound();

    return { txid: written.txid };
  }, dieOnStoreError);

  /** A system workflow's draft (by default) or active version against its preset's default. */
  const compare = Effect.fn("Workflows.compare")(function* (
    actor: WorkflowActor,
    id: string,
    against: "draft" | "active" = "draft",
  ) {
    const { workflow } = yield* accessOf(store, actor, id);
    const preset = workflow.presetKey ? presetByKey(workflow.presetKey) : null;

    if (workflow.ownerKind !== "system" || !preset)
      return yield* new Invalid({ message: "Only a system workflow has a default to compare." });

    let definition = draftOf(workflow.draftDefinition);

    if (against === "active") {
      const active = yield* activeVersionOf(store, workflow);

      if (!active) return yield* new Invalid({ message: "The workflow has no active version." });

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
  }, dieOnStoreError);

  const reset = Effect.fn("Workflows.reset")(function* (actor: WorkflowActor, id: string) {
    const { workspaceId, workflow, role } = yield* accessOf(store, actor, id);
    const preset = workflow.presetKey ? presetByKey(workflow.presetKey) : null;

    if (workflow.ownerKind !== "system" || !preset)
      return yield* new Invalid({ message: "Only a system workflow can be reset to default." });

    if (role !== "owner" && role !== "admin") return yield* forbiddenSystem();

    const now = yield* DateTime.nowAsDate;

    const written = yield* store.publish<WorkflowFailure>(
      workspaceId,
      id,
      (locked, triggers): PublishDecision<WorkflowFailure> => {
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
              createId(
                ID_PREFIXES[kind === "workflowTrigger" ? "workflow_trigger" : "workflow_version"],
              ),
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
      },
    );

    if (!written) return yield* notFound();

    if (!written.ok) return yield* written.error;

    return { txid: written.txid };
  }, dieOnStoreError);

  return { versions, version, restoreVersion, compare, reset };
}
