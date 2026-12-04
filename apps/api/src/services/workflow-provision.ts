import type { Kv } from "@comp/core/kv";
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
import { SYSTEM_PRESETS } from "./system-presets.ts";
import type { LockedMerge, WorkflowRow, WorkflowStore } from "./workflow-store.ts";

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

export interface ProvisioningDeps {
  readonly store: Pick<
    WorkflowStore,
    | "presetWorkflow"
    | "materialize"
    | "latestRevision"
    | "triggers"
    | "applyPresetUpdate"
    | "archivePresetWorkflows"
    | "workspacesWithout"
    | "outdatedPresetWorkflows"
  >;
  /** Marks, so `provisionAll` works through each preset version once. */
  readonly kv: Pick<Kv, "get" | "set">;
  readonly newId: (kind: "workflow" | "workflow_version" | "workflow_trigger") => string;
  readonly now: () => number;
  readonly log: (message: string, cause?: unknown) => void;
  /** `SYSTEM_PRESETS` by default. */
  readonly presets?: readonly WorkflowPreset[];
  /** The presets whose workflows provisioning archives; `RETIRED_PRESETS` by default. */
  readonly retired?: readonly WorkflowPreset[];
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

export function makeProvisioning(deps: ProvisioningDeps) {
  const { store, kv } = deps;
  const presets = deps.presets ?? SYSTEM_PRESETS;
  const retiredKeys = (deps.retired ?? RETIRED_PRESETS).map((preset) => preset.key);

  const newPresetId = (kind: PresetIdKind) =>
    deps.newId(
      kind === "workflow"
        ? "workflow"
        : kind === "workflowVersion"
          ? "workflow_version"
          : "workflow_trigger",
    );

  async function materializeIn(workspaceId: string, preset: WorkflowPreset) {
    if (await store.presetWorkflow(workspaceId, preset.key)) return false;

    return store.materialize(
      materializePlan(preset, workspaceId, { newId: newPresetId, now: new Date(deps.now()) }),
    );
  }

  /** Moves one copy to the preset's version; a check also when customized. */
  async function updateTo(workflow: WorkflowRow, preset: WorkflowPreset) {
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
      await store.latestRevision(workflow.id),
      await store.triggers(workflow.id),
      { newId: newPresetId, now: new Date(deps.now()) },
    );

    if (!plan) return false;

    return check
      ? store.applyPresetUpdate(workflow.id, workflow.presetVersion, plan, lockedMerge(preset))
      : store.applyPresetUpdate(workflow.id, workflow.presetVersion, plan);
  }

  /**
   * Every preset in one workspace (a new workspace, or a check it is missing), its outdated
   * copies moved on; its retired presets are archived.
   */
  async function provisionWorkspace(workspaceId: string) {
    let created = 0;

    for (const preset of presets) {
      // oxlint-disable-next-line no-await-in-loop -- one preset after another.
      if (await materializeIn(workspaceId, preset)) {
        created += 1;
        continue;
      }

      // oxlint-disable-next-line no-await-in-loop -- as above.
      const existing = await store.presetWorkflow(workspaceId, preset.key);

      if (existing)
        try {
          // oxlint-disable-next-line no-await-in-loop -- as above.
          await updateTo(existing, preset);
        } catch (cause) {
          deps.log(`workflows: preset update of ${existing.id} failed`, cause);
        }
    }

    if (retiredKeys.length > 0) await store.archivePresetWorkflows(retiredKeys, workspaceId);

    return created;
  }

  /**
   * At startup: every preset is materialized in the workspaces that lack it (one whose
   * `provision` job was lost gets its checks here), and, once per preset version, the copies
   * move on. Once per retired list, the retired presets' workflows are archived everywhere.
   */
  async function provisionAll() {
    const summary = { created: 0, updated: 0, archived: 0 };

    if (retiredKeys.length > 0 && !(await kv.get(retiredMark(retiredKeys)))) {
      summary.archived = await store.archivePresetWorkflows(retiredKeys, null);
      await kv.set(retiredMark(retiredKeys), "1", PROVISION_MARK_SECONDS);
    }

    for (const preset of presets) {
      let failed = false;

      // oxlint-disable-next-line no-await-in-loop -- one preset after another.
      for (const workspaceId of await store.workspacesWithout(preset.key)) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- as above.
          if (await materializeIn(workspaceId, preset)) summary.created += 1;
        } catch (cause) {
          failed = true;
          deps.log(`workflows: ${preset.key} in ${workspaceId} failed`, cause);
        }
      }

      // oxlint-disable-next-line no-await-in-loop -- as above.
      if (await kv.get(presetMark(preset))) continue;

      // oxlint-disable-next-line no-await-in-loop -- as above.
      for (const workflow of await store.outdatedPresetWorkflows(preset.key, preset.version)) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- as above.
          if (await updateTo(workflow, preset)) summary.updated += 1;
        } catch (cause) {
          // One workflow's update must not stop the other presets.
          failed = true;
          deps.log(`workflows: preset update of ${workflow.id} failed`, cause);
        }
      }

      // A failed update tries again at the next start.
      // oxlint-disable-next-line no-await-in-loop -- as above.
      if (!failed) await kv.set(presetMark(preset), "1", PROVISION_MARK_SECONDS);
    }

    return summary;
  }

  return { materializeIn, updateTo, provisionWorkspace, provisionAll };
}

export type Provisioning = ReturnType<typeof makeProvisioning>;
