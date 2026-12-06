import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "../compliance/compliance-kit.ts";
import type { StoreCall, WriteCall } from "../compliance/context.ts";
import type { Actor } from "../records/record-writes.ts";
import type {
  ControlLinksInput,
  FindingFilters,
  SetFindingStatusInput,
  VendorFindingDetailRow,
  VendorFindingRow,
} from "./vendor-finding-rows.ts";
import { pgVendorFindingsStore } from "./vendor-findings-store-pg.ts";

/** The port for vendor findings and control links: one compliance transaction per call. */
export interface VendorFindingsStoreService {
  readonly list: (actor: Actor, filters: FindingFilters) => StoreCall<readonly VendorFindingRow[]>;
  readonly get: (actor: Actor, id: string) => StoreCall<VendorFindingDetailRow>;
  /** Whether the finding is high or critical. */
  readonly isHigh: (actor: Actor, id: string) => StoreCall<boolean>;
  readonly setStatus: (actor: Actor, id: string, input: SetFindingStatusInput) => WriteCall<void>;
  readonly updateLinks: (actor: Actor, input: ControlLinksInput) => WriteCall<void>;
}

export class VendorFindingsStore extends Context.Service<
  VendorFindingsStore,
  VendorFindingsStoreService
>()("@comp/api/vendors/VendorFindingsStore") {
  /** The Postgres adapter; needs `ComplianceKit`. */
  static readonly layer = Layer.effect(
    VendorFindingsStore,
    Effect.gen(function* () {
      return pgVendorFindingsStore(yield* ComplianceKit);
    }),
  );
}
