import { createId, ID_PREFIXES } from "@comp/core/ids";
import { isCheckPresetKey } from "@comp/workflows/checks";
import { decodeDefinition } from "@comp/workflows/definition";
import {
  materializePlan,
  mergeLocked,
  type PresetIdKind,
  RETIRED_PRESETS,
  shouldUpdate,
  updatePlan,
  type WorkflowPreset,
} from "@comp/workflows/presets";
import { Context, DateTime, Effect, Layer } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { SYSTEM_PRESETS } from "./system-presets.ts";
import { type LockedMerge, type WorkflowRow, WorkflowStore } from "./workflow-store.ts";

/**
 * Provisioning (ADR 0057, spec 10.4): makes every system workflow in a workspace and moves the
 * copies to each newer preset version. The hub runs it (the `provision` job on the `hub` queue,
 * and `provisionAll` at its start), so the checks exist whether or not the agent is on.
 *
 * A check moves even when an owner customized it: its locked parts (the built-in step, its edge,
 * the triggers and the manual input) are the preset's, and its added steps stay (`mergeLocked`).
 * Any other preset moves only while nobody changed it, as in ADR 0038.
 */

const PROVISION_MARK_SECONDS = 30 * 86_400;

/** Set once these retired presets' workflows are archived in every workspace. */
const retiredMark = (keys: readonly string[]) => `workflow:retired:${keys.join(",")}`;

const presetMark = (preset: WorkflowPreset) => `workflow:preset:${preset.key}:v${preset.version}`;

/** The presets provisioning makes, and the retired ones whose workflows it archives. */
export interface ProvisionPresetList {
  readonly presets: readonly WorkflowPreset[];
  readonly retired: readonly WorkflowPreset[];
}

/** `SYSTEM_PRESETS` and `RETIRED_PRESETS` unless a test provides its own. */
export const ProvisionPresets = Context.Reference<ProvisionPresetList>(
  "@comp/api/workflows/ProvisionPresets",
  { defaultValue: () => ({ presets: SYSTEM_PRESETS, retired: RETIRED_PRESETS }) },
);

export interface ProvisionSummary {
  readonly created: number;
  readonly updated: number;
  readonly archived: number;
}

export interface ProvisioningService {
  /** Makes the preset's workflow in the workspace; false when it already has one. */
  readonly materializeIn: (workspaceId: string, preset: WorkflowPreset) => Effect.Effect<boolean>;
  /** Moves one copy to the preset's version; a check also when customized. */
  readonly updateTo: (workflow: WorkflowRow, preset: WorkflowPreset) => Effect.Effect<boolean>;
  /**
   * Every preset in one workspace (a new workspace, or a check it is missing), its outdated
   * copies moved on; its retired presets are archived. The number of workflows made.
   */
  readonly provisionWorkspace: (workspaceId: string) => Effect.Effect<number>;
  /**
   * At startup: every preset is materialized in the workspaces that lack it (one whose
   * `provision` job was lost gets its checks here), and, once per preset version, the copies
   * move on. Once per retired list, the retired presets' workflows are archived everywhere.
   */
  readonly provisionAll: () => Effect.Effect<ProvisionSummary>;
}

/** A check's locked merge onto a stored definition; one that no longer reads keeps nothing. */
function lockedMerge(preset: WorkflowPreset): LockedMerge {
  return {
    name: preset.name,
    description: preset.description,
    merge: (stored) => {
      const decoded = stored === null ? null : decodeDefinition(stored);

      return decoded?.ok ? mergeLocked(decoded.definition, preset) : preset.definition;
    },
  };
}

const newPresetId = (kind: PresetIdKind) =>
  createId(
    ID_PREFIXES[
      kind === "workflow"
        ? "workflow"
        : kind === "workflowVersion"
          ? "workflow_version"
          : "workflow_trigger"
    ],
  );

export class Provisioning extends Context.Service<Provisioning, ProvisioningService>()(
  "@comp/api/workflows/Provisioning",
) {
  /** Needs a `WorkflowStore`: `WorkflowStore.layer` in the app, a memory store in tests. */
  static readonly layer = Layer.effect(
    Provisioning,
    Effect.gen(function* () {
      const store = yield* WorkflowStore;
      const { presets, retired } = yield* ProvisionPresets;
      const retiredKeys = retired.map((preset) => preset.key);

      const materialize = Effect.fnUntraced(function* (
        workspaceId: string,
        preset: WorkflowPreset,
      ) {
        if (yield* store.presetWorkflow(workspaceId, preset.key)) return false;

        const now = yield* DateTime.nowAsDate;

        return yield* store.materialize(
          materializePlan(preset, workspaceId, { newId: newPresetId, now }),
        );
      });

      const update = Effect.fnUntraced(function* (workflow: WorkflowRow, preset: WorkflowPreset) {
        const check = isCheckPresetKey(preset.key);

        const current = {
          id: workflow.id,
          workspaceId: workflow.workspaceId,
          presetKey: workflow.presetKey,
          presetVersion: workflow.presetVersion,
          // A check's locked parts follow the preset even when an owner added steps.
          customizedAt: check ? null : workflow.customizedAt,
          status: workflow.status,
        };

        if (!shouldUpdate(current, preset)) return false;

        const plan = updatePlan(
          current,
          preset,
          yield* store.latestRevision(workflow.id),
          yield* store.triggers(workflow.id),
          { newId: newPresetId, now: yield* DateTime.nowAsDate },
        );

        if (!plan) return false;

        return yield* check
          ? store.applyPresetUpdate(workflow.id, workflow.presetVersion, plan, lockedMerge(preset))
          : store.applyPresetUpdate(workflow.id, workflow.presetVersion, plan);
      });

      const materializeIn = Effect.fn("Provisioning.materializeIn")(function* (
        workspaceId: string,
        preset: WorkflowPreset,
      ) {
        return yield* materialize(workspaceId, preset);
      }, dieOnStoreError);

      const updateTo = Effect.fn("Provisioning.updateTo")(function* (
        workflow: WorkflowRow,
        preset: WorkflowPreset,
      ) {
        return yield* update(workflow, preset);
      }, dieOnStoreError);

      const provisionWorkspace = Effect.fn("Provisioning.provisionWorkspace")(function* (
        workspaceId: string,
      ) {
        let created = 0;

        for (const preset of presets) {
          if (yield* materialize(workspaceId, preset)) {
            created += 1;
            continue;
          }

          const existing = yield* store.presetWorkflow(workspaceId, preset.key);

          if (existing)
            yield* update(existing, preset).pipe(
              Effect.catch((cause) =>
                Effect.logError(`workflows: preset update of ${existing.id} failed`, cause),
              ),
            );
        }

        if (retiredKeys.length > 0) yield* store.archivePresetWorkflows(retiredKeys, workspaceId);

        return created;
      }, dieOnStoreError);

      const provisionAll = Effect.fn("Provisioning.provisionAll")(function* () {
        let created = 0;
        let updated = 0;
        let archived = 0;

        if (retiredKeys.length > 0 && !(yield* store.provisionMarked(retiredMark(retiredKeys)))) {
          archived = yield* store.archivePresetWorkflows(retiredKeys, null);
          yield* store.markProvisioned(retiredMark(retiredKeys), PROVISION_MARK_SECONDS);
        }

        for (const preset of presets) {
          let failed = false;

          for (const workspaceId of yield* store.workspacesWithout(preset.key)) {
            const made = yield* materialize(workspaceId, preset).pipe(
              Effect.catch((cause) => {
                failed = true;

                return Effect.as(
                  Effect.logError(`workflows: ${preset.key} in ${workspaceId} failed`, cause),
                  false,
                );
              }),
            );

            if (made) created += 1;
          }

          if (yield* store.provisionMarked(presetMark(preset))) continue;

          for (const workflow of yield* store.outdatedPresetWorkflows(preset.key, preset.version)) {
            // One workflow's update must not stop the other presets.
            const moved = yield* update(workflow, preset).pipe(
              Effect.catch((cause) => {
                failed = true;

                return Effect.as(
                  Effect.logError(`workflows: preset update of ${workflow.id} failed`, cause),
                  false,
                );
              }),
            );

            if (moved) updated += 1;
          }

          // A failed update tries again at the next start.
          if (!failed) yield* store.markProvisioned(presetMark(preset), PROVISION_MARK_SECONDS);
        }

        return { created, updated, archived };
      }, dieOnStoreError);

      return Provisioning.of({ materializeIn, updateTo, provisionWorkspace, provisionAll });
    }),
  );
}
