import { AcceptanceRequired } from "@comp/core/api";
import { Context, Effect, Layer } from "effect";
import { type ComplianceError, txidOf } from "../compliance/context.ts";
import { dieOnStoreError } from "../../platform/failures.ts";
import type { Actor } from "../records/record-writes.ts";
import type {
  ControlLinksInput,
  FindingFilters,
  SetFindingStatusInput,
  VendorFindingDetailRow,
  VendorFindingRow,
} from "./vendor-finding-rows.ts";
import { VendorFindingsStore } from "./vendor-findings-store.ts";

/**
 * Vendor findings (spec 9.1.6, 11, 12): any member lists them, reads one with its Prowler result
 * and links, and sets a status. `wont_fix` on a high or critical finding needs a risk acceptance
 * with an expiry, which only owners and admins send; then one transaction finds or makes the
 * finding's risk (`RiskWriter.ensureForSource`, linked to the finding's controls), adds the
 * acceptance, sets the status, and records `vendor_finding.status_changed` and `risk.accepted`.
 * Members also edit a source's control links (`PATCH /api/control-links`) through `LinkWriter`.
 */

export type {
  ControlLinkRow,
  ControlLinksInput,
  FindingAcceptanceInput,
  FindingFilters,
  SetFindingStatusInput,
  VendorFindingDetailRow,
  VendorFindingRow,
} from "./vendor-finding-rows.ts";

export { FINDING_LIST_LIMIT } from "./vendor-finding-rows.ts";

type Written = Effect.Effect<{ readonly txid: number }, ComplianceError>;

export interface VendorFindingsService {
  readonly list: (
    actor: Actor,
    filters: FindingFilters,
  ) => Effect.Effect<readonly VendorFindingRow[], ComplianceError>;
  readonly get: (
    actor: Actor,
    id: string,
  ) => Effect.Effect<VendorFindingDetailRow, ComplianceError>;
  readonly setStatus: (
    actor: Actor,
    id: string,
    input: SetFindingStatusInput,
  ) => Effect.Effect<{ readonly txid: number }, ComplianceError | AcceptanceRequired>;
  /** `Controls.updateLinks`: a member's edit of a source's control links. */
  readonly updateLinks: (actor: Actor, input: ControlLinksInput) => Written;
}

export class VendorFindings extends Context.Service<VendorFindings, VendorFindingsService>()(
  "@comp/api/vendors/VendorFindings",
) {
  /** Needs `VendorFindingsStore`. */
  static readonly layer = Layer.effect(
    VendorFindings,
    Effect.gen(function* () {
      const store = yield* VendorFindingsStore;

      const list = Effect.fn("VendorFindings.list")(function* (
        actor: Actor,
        filters: FindingFilters,
      ) {
        return yield* store.list(actor, filters);
      }, dieOnStoreError);

      const get = Effect.fn("VendorFindings.get")(function* (actor: Actor, id: string) {
        return yield* store.get(actor, id);
      }, dieOnStoreError);

      const setStatus = Effect.fn("VendorFindings.setStatus")(function* (
        actor: Actor,
        id: string,
        input: SetFindingStatusInput,
      ) {
        const high = yield* store.isHigh(actor, id);

        if (input.status === "wont_fix" && high && !input.acceptance) {
          return yield* new AcceptanceRequired({
            message:
              "A high or critical finding needs a risk acceptance with an expiry before it is won't fix.",
          });
        }

        return txidOf(yield* store.setStatus(actor, id, input));
      }, dieOnStoreError);

      const updateLinks = Effect.fn("VendorFindings.updateLinks")(function* (
        actor: Actor,
        input: ControlLinksInput,
      ) {
        return txidOf(yield* store.updateLinks(actor, input));
      }, dieOnStoreError);

      return VendorFindings.of({ list, get, setStatus, updateLinks });
    }),
  );
}
