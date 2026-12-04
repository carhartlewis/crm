import {
  CHECK_CONCURRENCY,
  CHECKS,
  type CheckId,
  checkDefinition,
  checkPresetKey,
  HUB_CHECK_IDS,
  SCAN_CHECK_ID,
} from "@comp/workflows/checks";
import type { WorkflowPreset } from "@comp/workflows/presets";
import type { ListenerSpec } from "./listener.ts";
import { LISTENER_SPECS } from "./listeners/index.ts";

/**
 * The core checks as presets (ADR 0057, spec 10.1): one system workflow per hub listener, whose
 * triggers are the listener's events, and one for vendor scans with no triggers. The version
 * follows the listener: `listener.version + CHECKS[id].revision` (the scan check's revision
 * alone), so a listener whose rules or events change moves every workspace's check.
 * `check-presets.test.ts` keeps each version and trigger list in a fixture.
 */

const isHubCheck = (id: string): id is (typeof HUB_CHECK_IDS)[number] =>
  HUB_CHECK_IDS.some((check) => check === id);

function presetOf(id: CheckId, version: number, events: ListenerSpec["events"]): WorkflowPreset {
  return {
    key: checkPresetKey(id),
    version,
    name: CHECKS[id].name,
    description: CHECKS[id].description,
    concurrency: CHECK_CONCURRENCY,
    definition: checkDefinition(id, events),
  };
}

/** The check presets of these listeners; a listener without a `CHECKS` entry gets none. */
export function checkPresets(specs: readonly ListenerSpec[] = LISTENER_SPECS): WorkflowPreset[] {
  const hub = specs.flatMap((spec) =>
    isHubCheck(spec.id)
      ? [presetOf(spec.id, spec.version + CHECKS[spec.id].revision, spec.events)]
      : [],
  );

  return [...hub, presetOf(SCAN_CHECK_ID, CHECKS[SCAN_CHECK_ID].revision, [])];
}

export const CHECK_PRESETS: readonly WorkflowPreset[] = checkPresets();
