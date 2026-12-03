import type { TriggerSpec, WorkflowDefinition } from "./definition.ts";
import { isJsonObject, type JsonValue } from "./json.ts";
import { syncCalendar, syncConnectedMail, syncGoogleMail } from "./presets/contact-sync.ts";
import { fillField } from "./presets/fill-field.ts";
import { researchCompany, researchContact, researchDeal } from "./presets/research.ts";
import { nextRunAt } from "./schedule.ts";

/**
 * System workflows (spec 5.4), copied from comp-neo's `presets.ts`. A preset is a workflow that
 * ships in code. Provisioning materializes it into each workspace as a real workflow
 * (`owner_kind = system`), and moves workflows that nobody changed to each newer preset version.
 * The functions here are pure plans: the API writes them in one transaction.
 *
 * A preset's triggers are its definition's `triggers` (and `manual`), so the triggers a version
 * froze are the triggers it runs with.
 */
export interface WorkflowPreset {
  /** Never changes: a workspace that has a workflow with this key never gets the preset again. */
  readonly key: string;
  /** Raise it with every change to the preset. */
  readonly version: number;
  readonly name: string;
  readonly description: string;
  /** Runs at the same time per workspace. */
  readonly concurrency: number;
  /** The graph, with step code as text. */
  readonly definition: WorkflowDefinition;
}

/**
 * No system workflows (ADR 0054): every core check is a direct job in the API, as in comp-neo.
 * The mechanism stays for a later need.
 */
export const SYSTEM_PRESETS: readonly WorkflowPreset[] = [];

/**
 * The CRM's research, fill and contact sync presets (ADR 0053). Provisioning archives their
 * workflows in every workspace; stored workflows and versions still name them.
 */
export const RETIRED_PRESETS: readonly WorkflowPreset[] = [
  researchCompany,
  researchContact,
  researchDeal,
  fillField,
  syncCalendar,
  syncConnectedMail,
  syncGoogleMail,
];

/** A preset in code, current or retired: stored workflows still name retired ones. */
export function presetByKey(key: string): WorkflowPreset | null {
  return (
    SYSTEM_PRESETS.find((preset) => preset.key === key) ??
    RETIRED_PRESETS.find((preset) => preset.key === key) ??
    null
  );
}

/** Whether a preset key belongs to a retired preset, whose workflows provisioning archives. */
export function isRetiredPreset(key: string) {
  return RETIRED_PRESETS.some((preset) => preset.key === key);
}

/** The kind of ID the caller makes with `createId(ID_PREFIXES.<kind>)`. */
export type PresetIdKind = "workflow" | "workflowVersion" | "workflowTrigger";

export interface PlanDeps {
  readonly newId: (kind: PresetIdKind) => string;
  readonly now: Date;
}

/** A trigger row's stored config: `{ event }` or the schedule. */
export type TriggerConfig =
  | { readonly event: string }
  | Extract<TriggerSpec, { type: "schedule" }>["schedule"];

export function triggerConfigOf(trigger: TriggerSpec): TriggerConfig {
  return trigger.type === "event" ? { event: trigger.event } : trigger.schedule;
}

export interface TriggerRowPlan {
  readonly id: string;
  readonly workspaceId: string;
  readonly workflowId: string;
  readonly type: TriggerSpec["type"];
  readonly config: TriggerConfig;
  readonly enabled: true;
  readonly nextRunAt: Date | null;
}

export interface MaterializePlan {
  readonly workflow: {
    readonly id: string;
    readonly workspaceId: string;
    readonly ownerKind: "system";
    readonly presetKey: string;
    readonly presetVersion: number;
    readonly customizedAt: null;
    readonly name: string;
    readonly description: string;
    readonly status: "active";
    readonly draftDefinition: WorkflowDefinition;
    readonly activeVersionId: string;
    readonly concurrency: number;
  };
  readonly version: {
    readonly id: string;
    readonly workspaceId: string;
    readonly workflowId: string;
    readonly revision: number;
    readonly definition: WorkflowDefinition;
    readonly source: "preset" | "preset_reset";
    readonly publishedBy: null;
    readonly note: string;
  };
  readonly triggers: readonly TriggerRowPlan[];
}

function triggerRow(
  trigger: TriggerSpec,
  ids: { readonly id: string; readonly workspaceId: string; readonly workflowId: string },
  now: Date,
): TriggerRowPlan {
  return {
    ...ids,
    type: trigger.type,
    config: triggerConfigOf(trigger),
    enabled: true,
    nextRunAt:
      trigger.type === "schedule" ? nextRunAt(trigger.schedule, now, ids.workflowId) : null,
  };
}

/** The preset's enabled triggers. */
export function presetTriggers(preset: WorkflowPreset): TriggerSpec[] {
  return preset.definition.triggers.filter((trigger) => trigger.enabled);
}

/**
 * What materializing a preset writes in one transaction: the workflow (active, with the preset's
 * key and version), version 1 from the preset, and one trigger row per enabled preset trigger.
 * The unique key `(workspace_id, preset_key)` makes two concurrent writes create one workflow; the
 * caller inserts with ON CONFLICT DO NOTHING and stops when no row was inserted.
 */
export function materializePlan(
  preset: WorkflowPreset,
  workspaceId: string,
  deps: PlanDeps,
): MaterializePlan {
  const workflowId = deps.newId("workflow");
  const versionId = deps.newId("workflowVersion");

  return {
    workflow: {
      id: workflowId,
      workspaceId,
      ownerKind: "system",
      presetKey: preset.key,
      presetVersion: preset.version,
      customizedAt: null,
      name: preset.name,
      description: preset.description,
      status: "active",
      draftDefinition: preset.definition,
      activeVersionId: versionId,
      concurrency: preset.concurrency,
    },
    version: {
      id: versionId,
      workspaceId,
      workflowId,
      revision: 1,
      definition: preset.definition,
      source: "preset",
      publishedBy: null,
      note: `Preset version ${preset.version}`,
    },
    triggers: presetTriggers(preset).map((trigger) =>
      triggerRow(trigger, { id: deps.newId("workflowTrigger"), workspaceId, workflowId }, deps.now),
    ),
  };
}

/** A system workflow as `shouldUpdate` reads it. */
export interface PresetWorkflow {
  readonly id: string;
  readonly workspaceId: string;
  readonly presetKey: string | null;
  readonly presetVersion: number | null;
  readonly customizedAt: Date | string | null;
  readonly status: "draft" | "active" | "paused" | "archived";
}

/**
 * True when provisioning moves the workflow to this preset version on its own: it came from the
 * preset, nobody published a change to it (`customized_at` is null), it is not archived, and its
 * preset version is older. A changed workflow shows "update available" instead.
 */
export function shouldUpdate(workflow: PresetWorkflow, preset: WorkflowPreset): boolean {
  return (
    workflow.presetKey === preset.key &&
    workflow.customizedAt === null &&
    workflow.status !== "archived" &&
    (workflow.presetVersion ?? 0) < preset.version
  );
}

/** A stored trigger row, as preset updates read it. */
export interface StoredTrigger {
  readonly id: string;
  readonly type: string;
  readonly config: JsonValue;
  readonly enabled: boolean;
}

/** JSON with sorted keys, so two configs compare equal whatever order Postgres keeps. */
function canonical(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;

  if (isJsonObject(value))
    return `{${Object.entries(value)
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(",")}}`;

  return JSON.stringify(value) ?? "null";
}

export interface TriggerSync {
  /** Rows to switch on, with their next due time (null for an event). */
  readonly enable: readonly { readonly id: string; readonly nextRunAt: Date | null }[];
  /** Rows to switch off (and clear `next_run_at`). */
  readonly disable: readonly string[];
  /** Rows to insert. */
  readonly add: readonly TriggerRowPlan[];
}

/**
 * Makes a workflow's event and schedule triggers the preset's, as comp-neo's `matchTriggers`: one
 * enabled row for each preset trigger (an existing row with the same type and config, matched in
 * ID order, or a new row), and every other event or schedule row switched off, so a trigger an
 * older version had stops starting runs. A changed trigger is a new row; the old one is switched
 * off. Rows already in the right state are left out.
 */
export function matchPresetTriggers(
  rows: readonly StoredTrigger[],
  preset: WorkflowPreset,
  workflow: Pick<PresetWorkflow, "id" | "workspaceId">,
  deps: PlanDeps,
): TriggerSync {
  const ordered = rows
    .filter((row) => row.type === "event" || row.type === "schedule")
    .toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const keep = new Map<string, TriggerSpec>();
  const missing: TriggerSpec[] = [];

  for (const trigger of presetTriggers(preset)) {
    const config = canonical(triggerConfigOf(trigger));

    const match = ordered.find(
      (row) => !keep.has(row.id) && row.type === trigger.type && canonical(row.config) === config,
    );

    if (match) keep.set(match.id, trigger);
    else missing.push(trigger);
  }

  const enable: { id: string; nextRunAt: Date | null }[] = [];
  const disable: string[] = [];

  for (const row of ordered) {
    const trigger = keep.get(row.id);

    if (trigger && !row.enabled)
      enable.push({
        id: row.id,
        nextRunAt:
          trigger.type === "schedule" ? nextRunAt(trigger.schedule, deps.now, workflow.id) : null,
      });
    else if (!trigger && row.enabled) disable.push(row.id);
  }

  return {
    enable,
    disable,
    add: missing.map((trigger) =>
      triggerRow(
        trigger,
        {
          id: deps.newId("workflowTrigger"),
          workspaceId: workflow.workspaceId,
          workflowId: workflow.id,
        },
        deps.now,
      ),
    ),
  };
}

export interface UpdatePlan {
  readonly version: MaterializePlan["version"];
  readonly workflowPatch: {
    readonly draftDefinition: WorkflowDefinition;
    readonly activeVersionId: string;
    readonly presetVersion: number;
    readonly concurrency: number;
  };
  readonly triggers: TriggerSync;
}

/**
 * What moving a workflow to a newer preset version writes, or null when `shouldUpdate` says no.
 * The caller checks `shouldUpdate` again inside the transaction, because a member may have
 * published in between. With `reset`, it is Reset to default: it ignores `customized_at`, and the
 * caller clears it.
 */
export function updatePlan(
  workflow: PresetWorkflow,
  preset: WorkflowPreset,
  latestRevision: number,
  rows: readonly StoredTrigger[],
  deps: PlanDeps,
  reset = false,
): UpdatePlan | null {
  const allowed = reset
    ? workflow.presetKey === preset.key && workflow.status !== "archived"
    : shouldUpdate(workflow, preset);

  if (!allowed) return null;

  const versionId = deps.newId("workflowVersion");

  return {
    version: {
      id: versionId,
      workspaceId: workflow.workspaceId,
      workflowId: workflow.id,
      revision: latestRevision + 1,
      definition: preset.definition,
      source: reset ? "preset_reset" : "preset",
      publishedBy: null,
      note: reset
        ? `Reset to preset version ${preset.version}`
        : `Preset version ${preset.version}`,
    },
    workflowPatch: {
      draftDefinition: preset.definition,
      activeVersionId: versionId,
      presetVersion: preset.version,
      concurrency: preset.concurrency,
    },
    triggers: matchPresetTriggers(rows, preset, workflow, deps),
  };
}
