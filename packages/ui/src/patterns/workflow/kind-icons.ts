import aiAgent from "@carbon/icons/es/ai-agent/16.js";
import code from "@carbon/icons/es/code/16.js";
import download from "@carbon/icons/es/download/16.js";
import edit from "@carbon/icons/es/edit/16.js";
import eventSchedule from "@carbon/icons/es/event--schedule/16.js";
import flash from "@carbon/icons/es/flash/16.js";
import hourglass from "@carbon/icons/es/hourglass/16.js";
import locked from "@carbon/icons/es/locked/16.js";
import play from "@carbon/icons/es/play/16.js";
import repeat from "@carbon/icons/es/repeat/16.js";
import sendAlt from "@carbon/icons/es/send--alt/16.js";
import type { CarbonIconDescriptor } from "../../components/icon";
import type { AppRef, StepKind, TriggerKind, WorkflowStepView } from "./types";

// The kind icons (spec 8.3). Every kind has the same tile; only the icon
// shape differs. No kind has a colour.

export const STEP_KIND_ICON: Readonly<Record<StepKind, CarbonIconDescriptor>> = {
  read: download,
  process: code,
  write: edit,
  notify: sendAlt,
  agent: aiAgent,
  wait: hourglass,
  builtin: locked,
};

/** The lock on a built-in step: nobody can edit, move or delete it. */
export const LOCKED_ICON = locked;

export const TRIGGER_ICON: Readonly<Record<TriggerKind, CarbonIconDescriptor>> = {
  event: flash,
  schedule: eventSchedule,
  manual: play,
};

/** The `each` mark in a step's header label. */
export const EACH_ICON = repeat;

/** The writes marker. */
export const WRITES_ICON = edit;

/** The one connected app a step uses, for its tile. A step with no app, or more than one, has none. */
export function soleApp(step: Pick<WorkflowStepView, "grants">): AppRef | null {
  const apps = new Map<string, AppRef>();

  for (const grant of step.grants) if (grant.app) apps.set(grant.app.name, grant.app);

  return apps.size === 1 ? ([...apps.values()][0] ?? null) : null;
}

/** Whether a step may write: a grant with write access. */
export function canWrite(step: Pick<WorkflowStepView, "grants">): boolean {
  return step.grants.some((grant) => grant.access === "write");
}
