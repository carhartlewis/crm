import type { RegisteredListener } from "../listener.ts";
import { type ControlLinkDeps, makeControlLink } from "./control-link.ts";
import { controlState } from "./control-state.ts";
import { evidence } from "./evidence.ts";
import { peopleDirectory } from "./people-directory.ts";
import { makePolicyDraft, type PolicyDraftDeps } from "./policy-draft.ts";
import { policyDrift } from "./policy-drift.ts";
import { risks } from "./risks.ts";
import { scoreHistory } from "./score-history.ts";
import { signals } from "./signals.ts";
import { tasks } from "./tasks.ts";
import { trustClaims } from "./trust-claims.ts";
import { makeVendorReports, type VendorReportsDeps } from "./vendor-reports.ts";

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
}

/**
 * Every listener the hub runs: the static ones, and `control-link`, `vendor-reports` and
 * `policy-draft`.
 */
export const hubListeners = (deps: ListenerDeps): readonly RegisteredListener[] => [
  ...LISTENERS,
  makeControlLink(deps.controlLink),
  makeVendorReports(deps.vendorReports),
  makePolicyDraft(deps.policyDraft),
];
