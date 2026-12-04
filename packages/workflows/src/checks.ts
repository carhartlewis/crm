import {
  BUILTIN_STEP_KEY,
  TRIGGER_KEY,
  type TriggerSpec,
  type WorkflowDefinition,
  type WorkflowNode,
} from "./definition.ts";
import type { TallyKey } from "@comp/core/events/listener";
import type { EventType } from "./events.ts";

export { BUILTIN_STEP_KEY } from "./definition.ts";

/**
 * The core checks (ADR 0057, spec 10.1). Each one is a system workflow in every workspace, with
 * preset key `check:<id>`, whose first step is a locked built-in step that the API runs: a hub
 * listener's `apply` (`hub:<id>`), or a vendor scan (`scans:scan`). Client-safe: the web reads the
 * names and the pause warning here, and the API builds the presets from these and the listener
 * registry (`apps/api/src/services/hub/check-presets.ts`).
 */

/** The checks a hub listener runs: one per listener, with the listener's id. */
export const HUB_CHECK_IDS = [
  "people-directory",
  "control-link",
  "signals",
  "evidence",
  "control-state",
  "tasks",
  "task-words",
  "risks",
  "vendor-reports",
  "policy-drift",
  "policy-draft",
  "trust-claims",
  "score-history",
] as const;

/** The vendor scan check: a run per scan, started by `scan-tick` and Scan now. */
export const SCAN_CHECK_ID = "vendor-scans";

export const CHECK_IDS = [...HUB_CHECK_IDS, SCAN_CHECK_ID] as const;

export type CheckId = (typeof CHECK_IDS)[number];

export type HubCheckId = (typeof HUB_CHECK_IDS)[number];

export interface CheckInfo {
  /** The workflow's name, and its built-in step's. */
  readonly name: string;
  readonly description: string;
  /** What the UI says before an owner pauses it. */
  readonly pauseWarning: string;
  /**
   * Raise it for a change to the name, description or warning. The preset version is the
   * listener's version plus this (the scan check's is this alone).
   */
  readonly revision: number;
}

export const CHECKS: Readonly<Record<CheckId, CheckInfo>> = {
  "people-directory": {
    name: "Add members to People",
    description: "Adds each member who joins the workspace to People, so their checks start.",
    pauseWarning:
      "New members stop appearing in People for this workspace until you resume, and their checks do not start.",
    revision: 0,
  },
  "control-link": {
    name: "Link findings to controls",
    description:
      "Links each new scan finding, pentest finding and report exception to the controls it affects.",
    pauseWarning:
      "New findings stay unlinked, so they do not count against any control until you resume.",
    revision: 0,
  },
  signals: {
    name: "Collect control signals",
    description:
      "Turns changes to people, policies, vendors, findings, devices and risks into pass and fail signals on controls.",
    pauseWarning:
      "Controls stop receiving signals for this workspace until you resume, so evidence and control state stop updating.",
    revision: 0,
  },
  evidence: {
    name: "Keep evidence up to date",
    description: "Adds proof when a signal passes and takes it back when the signal fails or goes.",
    pauseWarning:
      "Evidence stops updating for this workspace until you resume. Passing signals add no proof.",
    revision: 0,
  },
  "control-state": {
    name: "Keep control state current",
    description:
      "Works out each control's state again when its evidence, signals, status or risk acceptance change.",
    pauseWarning:
      "Control states and framework scores stop updating for this workspace until you resume.",
    revision: 0,
  },
  tasks: {
    name: "Open and close compliance tasks",
    description:
      "Opens one task for each kind of work, such as unpublished policies, due evidence, reviews and missing checks, with each record as an item, and closes it once every item is fixed.",
    pauseWarning: "Compliance tasks stop opening and closing for this workspace until you resume.",
    revision: 0,
  },
  risks: {
    name: "Raise risks from failing controls",
    description:
      "Raises a risk when a high or critical failure passes its fix-by date, or a vendor report has exceptions.",
    pauseWarning: "No new risks are raised from failing controls until you resume.",
    revision: 0,
  },
  "task-words": {
    name: "Name compliance tasks",
    description:
      "Writes a title and a short description for each compliance task from the records it covers, when they change.",
    pauseWarning: "Compliance tasks keep their plain titles until you resume.",
    revision: 0,
  },
  "vendor-reports": {
    name: "Read vendor security reports",
    description:
      "Reads each uploaded vendor report: its type, period, opinion, exceptions and customer requirements.",
    pauseWarning: "Uploaded vendor reports wait unread until you resume.",
    revision: 0,
  },
  "policy-drift": {
    name: "Spot policy drift",
    description: "Compares the tools your policies name with the vendors and apps you use.",
    pauseWarning: "Policy drift is not detected for this workspace until you resume.",
    revision: 0,
  },
  "policy-draft": {
    name: "Draft policy updates for drift",
    description: "Asks the agent to draft a policy update for each drift it finds.",
    pauseWarning: "Drift gets no draft policy update until you resume.",
    revision: 0,
  },
  "trust-claims": {
    name: "Keep trust center claims current",
    description:
      "Updates the trust center's framework claims, policies and subprocessors as controls and vendors change.",
    pauseWarning: "The trust center stops updating for this workspace until you resume.",
    revision: 0,
  },
  "score-history": {
    name: "Record daily framework scores",
    description: "Records each framework's score once a day for the score history.",
    pauseWarning: "Daily framework scores are not recorded until you resume.",
    revision: 0,
  },
  "vendor-scans": {
    name: "Scan connected vendors",
    description:
      "Scans each connected vendor account on its own interval and records the findings.",
    pauseWarning:
      "Scheduled vendor scans stop for this workspace until you resume, and Scan now is off.",
    revision: 1,
  },
};

const PREFIX = "check:";

/** The preset key of a check's system workflow. */
export const checkPresetKey = (id: CheckId) => `${PREFIX}${id}`;

const isCheckId = (value: string): value is CheckId => CHECK_IDS.some((id) => id === value);

/** The check a preset key names, or null for any other workflow. */
export function checkIdOf(presetKey: string | null | undefined): CheckId | null {
  if (!presetKey?.startsWith(PREFIX)) return null;

  const id = presetKey.slice(PREFIX.length);

  return isCheckId(id) ? id : null;
}

/** Whether a preset key is a check's: `check:` workflows run only through the hub or scans. */
export const isCheckPresetKey = (presetKey: string | null | undefined) =>
  presetKey?.startsWith(PREFIX) === true;

/** The built-in step's action: `hub:<id>`, or `scans:scan` for the scan check. */
export const builtinAction = (id: CheckId) => (id === SCAN_CHECK_ID ? "scans:scan" : `hub:${id}`);

/** The check a built-in action runs. */
export function checkIdOfAction(action: string): CheckId | null {
  if (action === "scans:scan") return SCAN_CHECK_ID;

  return action.startsWith("hub:") ? checkIdOf(`${PREFIX}${action.slice(4)}`) : null;
}

/** Added steps of a check run at most this many at a time in a workspace. */
export const CHECK_CONCURRENCY = 5;

/** The built-in step of a check: locked, first, no code. */
export function builtinNode(id: CheckId): WorkflowNode {
  return {
    key: BUILTIN_STEP_KEY,
    name: CHECKS[id].name,
    label: "Built in",
    kind: "builtin",
    inputs: [],
    outputs: [{ name: "summary", description: "What the check wrote" }],
    tools: [],
    code: null,
    agent: null,
    each: null,
    builtin: { action: builtinAction(id) },
  };
}

/**
 * A check's definition: the built-in step, its edge from the trigger, one enabled event trigger
 * per event (none for the scan check) and no manual input.
 */
export function checkDefinition(id: CheckId, events: readonly EventType[]): WorkflowDefinition {
  const triggers: TriggerSpec[] = [...new Set(events)].map((event) => ({
    type: "event",
    event,
    enabled: true,
  }));

  return {
    nodes: [builtinNode(id)],
    edges: [{ from: TRIGGER_KEY, to: BUILTIN_STEP_KEY }],
    triggers,
    manual: null,
  };
}

/** What a check's start line says in the editor (spec 10.5). */
export function checkStartText(id: CheckId, triggers: number): string {
  if (id === SCAN_CHECK_ID) return "On each connection's scan interval";

  return `Starts on ${triggers} ${triggers === 1 ? "event" : "events"}`;
}

export { TALLY_KEYS, type TallyKey } from "@comp/core/events/listener";

/**
 * The output of a hub check's built-in step. A batch of n deliveries writes the batch's summary
 * to each of its n runs, with `batch: n`.
 */
export interface CheckSummary {
  readonly batch: number;
  readonly written: Partial<Record<TallyKey, number>>;
  /** Events the listener emitted. */
  readonly emitted: number;
}

/** The output of the scan check's built-in step: one scan. */
export interface ScanSummary {
  readonly scanId: string;
  readonly vendorId: string;
  readonly connectionId: string;
  readonly coverage: string | null;
  readonly found: number;
  readonly reopened: number;
  readonly fixed: number;
}
