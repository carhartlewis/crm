import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "../compliance/compliance-kit.ts";
import type { StoreCall, WriteCall } from "../compliance/context.ts";
import type { Actor } from "../records/record-writes.ts";
import type { ControlChange, ControlDetail, RequirementDetail } from "./controls.ts";
import { pgControlsStore } from "./controls-store-pg.ts";

/** The port for controls and requirements: each call reads or writes in one transaction. */
export interface ControlsStoreService {
  readonly getControl: (actor: Actor, id: string) => StoreCall<ControlDetail>;
  readonly updateControl: (actor: Actor, id: string, input: ControlChange) => WriteCall<void>;
  readonly getRequirement: (actor: Actor, id: string) => StoreCall<RequirementDetail>;
}

export class ControlsStore extends Context.Service<ControlsStore, ControlsStoreService>()(
  "@comp/api/controls/ControlsStore",
) {
  /** The Postgres adapter; needs `ComplianceKit`. */
  static readonly layer = Layer.effect(
    ControlsStore,
    Effect.gen(function* () {
      return pgControlsStore(yield* ComplianceKit);
    }),
  );
}
