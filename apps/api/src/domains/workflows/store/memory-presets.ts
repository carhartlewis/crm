import { Effect } from "effect";
import { configJson, type MemoryState } from "./memory-state.ts";
import type { WorkflowStoreService } from "../workflow-store.ts";
import { definitionJson } from "./definition-json.ts";

/** Presets in memory: materializing, updating and archiving system workflows, and the marks. */
export function memoryPresetStore(
  state: MemoryState,
): Pick<
  WorkflowStoreService,
  | "workspaces"
  | "workspacesWithout"
  | "archivePresetWorkflows"
  | "materialize"
  | "outdatedPresetWorkflows"
  | "latestRevision"
  | "triggers"
  | "applyPresetUpdate"
  | "provisionMarked"
  | "markProvisioned"
> {
  const { members, workflows, versions, triggers, marks } = state;

  return {
    workspaces: () =>
      Effect.sync(() => [...new Set([...members].map((pair) => pair.split(":")[0] ?? ""))]),

    workspacesWithout: (presetKey) =>
      Effect.sync(() =>
        [...new Set([...members].map((pair) => pair.split(":")[0] ?? ""))]
          .filter(
            (workspaceId) =>
              ![...workflows.values()].some(
                (w) => w.workspaceId === workspaceId && w.presetKey === presetKey,
              ),
          )
          .toSorted(),
      ),

    archivePresetWorkflows: (presetKeys, workspaceId) =>
      Effect.sync(() => {
        let archived = 0;

        for (const workflow of workflows.values()) {
          if (
            workflow.ownerKind !== "system" ||
            workflow.presetKey === null ||
            !presetKeys.includes(workflow.presetKey) ||
            workflow.status === "archived" ||
            (workspaceId !== null && workflow.workspaceId !== workspaceId)
          )
            continue;

          workflows.set(workflow.id, { ...workflow, status: "archived" });
          archived += 1;
        }

        return archived;
      }),

    materialize: (plan) =>
      Effect.sync(() => {
        if (
          [...workflows.values()].some(
            (w) =>
              w.workspaceId === plan.workflow.workspaceId &&
              w.presetKey === plan.workflow.presetKey,
          )
        )
          return false;

        workflows.set(plan.workflow.id, {
          ...plan.workflow,
          draftDefinition: definitionJson(plan.workflow.draftDefinition),
          consecutiveFailures: 0,
          suspendedReason: null,
        });
        versions.set(plan.version.id, {
          ...plan.version,
          definition: definitionJson(plan.version.definition),
        });

        for (const trigger of plan.triggers)
          triggers.set(trigger.id, { ...trigger, config: configJson(trigger.config) });

        return true;
      }),

    outdatedPresetWorkflows: (presetKey, version) =>
      Effect.sync(() =>
        [...workflows.values()].filter(
          (w) => w.presetKey === presetKey && (w.presetVersion ?? 0) < version,
        ),
      ),

    latestRevision: (workflowId) =>
      Effect.sync(() =>
        Math.max(
          0,
          ...[...versions.values()].flatMap((v) =>
            v.workflowId === workflowId ? [v.revision] : [],
          ),
        ),
      ),

    triggers: (workflowId) =>
      Effect.sync(() =>
        [...triggers.values()].flatMap((trigger) =>
          trigger.workflowId === workflowId
            ? [
                {
                  id: trigger.id,
                  type: trigger.type,
                  config: trigger.config,
                  enabled: trigger.enabled,
                },
              ]
            : [],
        ),
      ),

    applyPresetUpdate: (workflowId, fromVersion, plan, locked) =>
      Effect.sync(() => {
        const workflow = workflows.get(workflowId);

        if (
          !workflow ||
          workflow.status === "archived" ||
          (workflow.customizedAt !== null && !locked) ||
          workflow.presetVersion !== fromVersion
        )
          return false;

        const revision =
          Math.max(
            0,
            ...[...versions.values()].flatMap((v) =>
              v.workflowId === workflowId ? [v.revision] : [],
            ),
          ) + 1;

        const active = workflow.activeVersionId
          ? versions.get(workflow.activeVersionId)
          : undefined;

        // Unpublished edits stay: only a draft that is still the active version takes the preset's.
        const keepDraft =
          active !== undefined && !Bun.deepEquals(workflow.draftDefinition, active.definition);

        versions.set(plan.version.id, {
          ...plan.version,
          revision,
          definition: definitionJson(
            locked ? locked.merge(active?.definition ?? null) : plan.version.definition,
          ),
          publishedBy: locked ? (active?.publishedBy ?? null) : plan.version.publishedBy,
        });
        workflows.set(workflowId, {
          ...workflow,
          ...plan.workflowPatch,
          // A check's name and description follow the preset (nobody can rename one).
          name: locked ? locked.name : workflow.name,
          description: locked ? locked.description : workflow.description,
          draftDefinition: locked
            ? definitionJson(locked.merge(workflow.draftDefinition))
            : keepDraft
              ? workflow.draftDefinition
              : definitionJson(plan.workflowPatch.draftDefinition),
        });

        for (const entry of plan.triggers.enable) {
          const row = triggers.get(entry.id);

          if (row) triggers.set(entry.id, { ...row, enabled: true, nextRunAt: entry.nextRunAt });
        }

        for (const triggerId of plan.triggers.disable) {
          const row = triggers.get(triggerId);

          if (row) triggers.set(triggerId, { ...row, enabled: false, nextRunAt: null });
        }

        for (const trigger of plan.triggers.add)
          triggers.set(trigger.id, { ...trigger, config: configJson(trigger.config) });

        return true;
      }),

    provisionMarked: (mark) => Effect.sync(() => marks.has(mark)),

    markProvisioned: (mark) =>
      Effect.sync(() => {
        marks.set(mark, "1");
      }),
  };
}
