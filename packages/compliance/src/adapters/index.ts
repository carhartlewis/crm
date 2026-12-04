import type { LinkSourceKind, SourceKind } from "@comp/core/compliance";
import type { EventType } from "@comp/core/events";
import { CORE_TASK_EVENTS, type TaskRuleInfo } from "../tasks.ts";
import { type DeviceState, deviceAdapter } from "./device.ts";
import { type PentestFindingState, pentestFindingAdapter } from "./pentest-finding.ts";
import { type PentestRunState, pentestRunAdapter } from "./pentest-run.ts";
import { type PolicyState, policyAdapter } from "./policy.ts";
import { type RiskAcceptanceState, riskAcceptanceAdapter } from "./risk-acceptance.ts";
import { type RiskRegisterState, riskRegisterAdapter } from "./risk-register.ts";
import type { ClockColumn, SignalAdapter } from "./types.ts";
import { type VendorState, vendorAdapter } from "./vendor.ts";
import { type VendorFindingState, vendorFindingAdapter } from "./vendor-finding.ts";
import { type VendorRequirementState, vendorRequirementAdapter } from "./vendor-requirement.ts";
import { type WorkforceState, workforceAdapter } from "./workforce.ts";

/**
 * Every signal adapter, one per `SourceKind` (spec 8.10). A module adds its kind to
 * `SOURCE_KINDS` with its adapter, and the compiler then requires the entry here. The hub derives
 * its events, task rules, clock columns and link text from this registry.
 */

export * from "./device.ts";

export * from "./pentest-finding.ts";

export * from "./pentest-run.ts";

export * from "./policy.ts";

export * from "./risk-acceptance.ts";

export * from "./risk-register.ts";

export * from "./types.ts";

export * from "./vendor.ts";

export * from "./vendor-finding.ts";

export * from "./vendor-requirement.ts";

export * from "./workforce.ts";

/** The state of each Jev link adapter, by kind. */
export interface LinkSourceStates {
  readonly vendor_finding: VendorFindingState;
  readonly vendor_requirement: VendorRequirementState;
  readonly pentest_finding: PentestFindingState;
}

/** The state each adapter's `signals` reads, by source kind. */
export interface SourceStates extends LinkSourceStates {
  readonly workforce: WorkforceState;
  readonly policy: PolicyState;
  readonly vendor: VendorState;
  readonly risk_register: RiskRegisterState;
  readonly risk_acceptance: RiskAcceptanceState;
  readonly pentest_run: PentestRunState;
  readonly device: DeviceState;
}

export type SourceState<K extends SourceKind> = SourceStates[K];

export type LinkAdapters = {
  readonly [K in LinkSourceKind]: SignalAdapter<K, LinkSourceStates[K]>;
};

/** The adapters whose controls Jev links (spec 9.1.6, 9.2, 9.3). */
export const LINK_ADAPTERS: LinkAdapters = {
  vendor_finding: vendorFindingAdapter,
  vendor_requirement: vendorRequirementAdapter,
  pentest_finding: pentestFindingAdapter,
};

export type Adapters = { readonly [K in SourceKind]: SignalAdapter<K, SourceStates[K]> };

export const ADAPTERS: Adapters = {
  workforce: workforceAdapter,
  policy: policyAdapter,
  vendor: vendorAdapter,
  risk_register: riskRegisterAdapter,
  risk_acceptance: riskAcceptanceAdapter,
  pentest_run: pentestRunAdapter,
  device: deviceAdapter,
  ...LINK_ADAPTERS,
};

/**
 * How the API reads a source's rows into its state, one reader per kind. `sources` lists every
 * source of a workspace, for reconcile; `read` returns null for a source that is gone, whose
 * signals then become `void`.
 */
export type SourceReaders<Tx> = {
  readonly [K in SourceKind]: {
    readonly sources: (tx: Tx, workspaceId: string) => Promise<readonly string[]>;
    readonly read: (
      tx: Tx,
      workspaceId: string,
      sourceId: string,
    ) => Promise<SourceStates[K] | null>;
  };
};

/** The readers of the Jev link sources. */
export type LinkSourceReaders<Tx> = Pick<SourceReaders<Tx>, LinkSourceKind>;

const LINK_ADAPTER_LIST = Object.values(LINK_ADAPTERS);

/** The events that add a source that needs links: the `control-link` listener's events. */
export const LINK_ON_EVENTS: readonly EventType[] = [
  ...new Set(
    LINK_ADAPTER_LIST.flatMap((adapter) =>
      adapter.links.by === "jev" ? adapter.links.linkOn : [],
    ),
  ),
];

/** The Jev link adapters whose `linkOn` lists an event. */
export function linkAdaptersOn(type: EventType) {
  return LINK_ADAPTER_LIST.filter(
    (adapter) => adapter.links.by === "jev" && adapter.links.linkOn.includes(type),
  );
}

const ADAPTER_LIST = Object.values(ADAPTERS);

const unique = <T>(values: readonly T[]) => [...new Set(values)];

/** Every event an adapter lists: the `signals` listener's events, with `control_link.changed`. */
export const ADAPTER_EVENTS: readonly EventType[] = unique(
  ADAPTER_LIST.flatMap((adapter) => adapter.events),
);

/** The task rules that adapters hold. */
export const ADAPTER_TASK_RULES: readonly TaskRuleInfo[] = ADAPTER_LIST.flatMap(
  (adapter) => adapter.tasks ?? [],
);

/** The `tasks` listener's events: its core rules' events plus every adapter rule's events. */
export const TASK_EVENTS: readonly EventType[] = unique([
  ...CORE_TASK_EVENTS,
  ...ADAPTER_TASK_RULES.flatMap((rule) => rule.events),
]);

/** The adapters' time columns, for the clock (8.9). */
export const ADAPTER_CLOCK: readonly ClockColumn[] = ADAPTER_LIST.flatMap(
  (adapter) => adapter.clock ?? [],
);

/** The adapters that list an event. */
export function adaptersFor(type: EventType) {
  return ADAPTER_LIST.filter((adapter) => adapter.events.includes(type));
}
