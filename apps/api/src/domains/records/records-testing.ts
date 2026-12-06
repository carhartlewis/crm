/**
 * Test wiring for the record services (ADR 0062): `Records` and `Companies` from their layers
 * over a memory store, with after-commit hooks that do nothing unless a test passes its own.
 */
import { Effect, Layer } from "effect";
import { Companies } from "../companies/companies.ts";
import { CompanyEvents, type CompanyEventsService } from "../companies/company-events.ts";
import { DealBases } from "../money/deal-bases.ts";
import { MoneyStore, type MoneyStoreService } from "../money/money-store.ts";
import { createMemoryMoneyStore } from "../money/money-store-memory.ts";
import { RecordEvents, type RecordEventsService } from "./record-events.ts";
import { Records } from "./records.ts";
import { RecordStore, type RecordStoreService } from "./records-store.ts";
import { createMemoryRecordStore } from "./records-store-memory.ts";

const nothing = () => Effect.void;

export interface RecordLayerOptions {
  /** `workspaceId:userId` pairs. */
  readonly members: Iterable<string>;
  /** Owners and admins, as `workspaceId:userId` pairs. */
  readonly managers?: Iterable<string>;
  /** A store to use instead of the memory one, such as one that fails. */
  readonly store?: RecordStoreService;
  /** Rates for deal base amounts; none by default (only the reporting currency converts). */
  readonly money?: MoneyStoreService;
  readonly recordEvents?: Partial<RecordEventsService>;
  readonly companyEvents?: Partial<CompanyEventsService>;
}

/** `Records` and `Companies` over one memory store; `memory` is that store. */
export function recordLayers(options: RecordLayerOptions) {
  const memory = createMemoryRecordStore(options.members, options.managers);

  const layer = Layer.mergeAll(Records.layer, Companies.layer).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(RecordStore, options.store ?? memory.store),
        DealBases.layer.pipe(
          Layer.provide(
            Layer.succeed(MoneyStore, options.money ?? createMemoryMoneyStore([]).store),
          ),
        ),
        Layer.succeed(RecordEvents, {
          contactCreated: nothing,
          dealCreated: nothing,
          dealStageChanged: nothing,
          ...options.recordEvents,
        }),
        Layer.succeed(CompanyEvents, {
          created: nothing,
          researched: nothing,
          domainChanged: nothing,
          removed: nothing,
          ...options.companyEvents,
        }),
      ),
    ),
  );

  return { memory, layer };
}

/** Both services, read from a runtime built on `recordLayers(...).layer`. */
export const recordServices = Effect.gen(function* () {
  return { records: yield* Records, companies: yield* Companies };
});
