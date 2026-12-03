import type { SourceKind } from "@comp/core/compliance";
import type { EventType } from "@comp/core/events";
import { CORE_TASK_EVENTS, type TaskRuleInfo } from "../tasks.ts";
import { type PolicyState, policyAdapter } from "./policy.ts";
import { type RiskAcceptanceState, riskAcceptanceAdapter } from "./risk-acceptance.ts";
import { type RiskRegisterState, riskRegisterAdapter } from "./risk-register.ts";
import type { ClockColumn, SignalAdapter } from "./types.ts";
import { type VendorState, vendorAdapter } from "./vendor.ts";
import { type WorkforceState, workforceAdapter } from "./workforce.ts";

/**
 * Every signal adapter, one per `SourceKind` (spec 8.10). A module adds its kind to
 * `SOURCE_KINDS` with its adapter, and the compiler then requires the entry here. The hub derives
 * its events, task rules, clock columns and link text from this registry.
 */

export * from "./policy.ts";

export * from "./risk-acceptance.ts";

export * from "./risk-register.ts";

export * from "./types.ts";

export * from "./vendor.ts";

export * from "./workforce.ts";

/** The state each adapter's `signals` reads, by source kind. */
export interface SourceStates {
  readonly workforce: WorkforceState;
  readonly policy: PolicyState;
  readonly vendor: VendorState;
  readonly risk_register: RiskRegisterState;
  readonly risk_acceptance: RiskAcceptanceState;
}

export type SourceState<K extends SourceKind> = SourceStates[K];

export type Adapters = { readonly [K in SourceKind]: SignalAdapter<K, SourceStates[K]> };

export const ADAPTERS: Adapters = {
  workforce: workforceAdapter,
  policy: policyAdapter,
  vendor: vendorAdapter,
  risk_register: riskRegisterAdapter,
  risk_acceptance: riskAcceptanceAdapter,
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
