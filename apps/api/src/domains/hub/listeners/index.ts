import type { ListenerSpec, RegisteredListener } from "../listener.ts";
import {
  CONTROL_LINK_SPEC,
  type ControlLinkDeps,
  makeControlLink,
} from "./control-link/control-link.ts";
import { controlState } from "./control-state.ts";
import { evidence } from "./evidence.ts";
import { peopleDirectory } from "./people-directory.ts";
import {
  makePolicyDraft,
  POLICY_DRAFT_SPEC,
  type PolicyDraftDeps,
} from "./policy-draft/policy-draft.ts";
import { policyDrift } from "./policy-drift.ts";
import { risks } from "./risks.ts";
import { scoreHistory } from "./score-history.ts";
import { signals } from "./signals.ts";
import { makeTaskWords, TASK_WORDS_SPEC, type TaskWordsDeps } from "./task-words/task-words.ts";
import { tasks } from "./tasks/tasks.ts";
import { trustClaims } from "./trust-claims.ts";
import {
  makeVendorReports,
  VENDOR_REPORTS_SPEC,
  type VendorReportsDeps,
} from "./vendor-reports/vendor-reports.ts";

/**
 * Every hub listener (ADR 0054, spec 8.4), as code in a static registry. A listener's id is
 * stored on each of its deliveries, so it never changes; raise its `version` when its output
 * rules change, and every workspace reconciles (spec 8.8). `registry.test.ts` checks the ids,
 * the event names and the loop bound.
 */
export const LISTENERS: readonly RegisteredListener[] = [
  peopleDirectory,
  signals,
  evidence,
  controlState,
  tasks,
  risks,
  trustClaims,
  scoreHistory,
  policyDrift,
];

/** What the listeners that call Jev, the AI Gateway, storage or the agent are built with. */
export interface ListenerDeps {
  readonly controlLink: ControlLinkDeps;
  readonly vendorReports: VendorReportsDeps;
  readonly policyDraft: PolicyDraftDeps;
  readonly taskWords: TaskWordsDeps;
}

/**
 * Every listener the hub runs: the static ones, and `control-link`, `vendor-reports`,
 * `policy-draft` and `task-words`.
 */
export const hubListeners = (deps: ListenerDeps): readonly RegisteredListener[] => [
  ...LISTENERS,
  makeControlLink(deps.controlLink),
  makeVendorReports(deps.vendorReports),
  makePolicyDraft(deps.policyDraft),
  makeTaskWords(deps.taskWords),
];

/**
 * Every listener's id, version and events, built without deps: each is the built-in step of one
 * system check (ADR 0057, `check-presets.ts`). `registry.test.ts` keeps it equal to
 * `hubListeners(deps)`.
 */
export const LISTENER_SPECS: readonly ListenerSpec[] = [
  ...LISTENERS.map(({ id, version, events }) => ({ id, version, events })),
  CONTROL_LINK_SPEC,
  VENDOR_REPORTS_SPEC,
  POLICY_DRAFT_SPEC,
  TASK_WORDS_SPEC,
];
