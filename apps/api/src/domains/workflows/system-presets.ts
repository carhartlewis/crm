import { RETIRED_PRESETS, type WorkflowPreset } from "@comp/workflows/presets";
import { CHECK_PRESETS } from "../hub/check-presets.ts";

/**
 * The system workflows provisioning makes in every workspace (ADR 0057): the core checks. Their
 * triggers come from the hub's listener registry, so the list lives in the API.
 */
export const SYSTEM_PRESETS: readonly WorkflowPreset[] = CHECK_PRESETS;

/** A preset in code, current or retired: stored workflows still name retired ones. */
export function presetByKey(key: string): WorkflowPreset | null {
  return (
    SYSTEM_PRESETS.find((preset) => preset.key === key) ??
    RETIRED_PRESETS.find((preset) => preset.key === key) ??
    null
  );
}
