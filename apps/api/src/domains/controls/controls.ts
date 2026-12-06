import { type ControlStatus } from "@comp/core/compliance";
import { Context, Effect, Layer } from "effect";
import { type ComplianceError, txidOf } from "../compliance/context.ts";
import type { Actor } from "../records/record-writes.ts";
import { dieOnStoreError } from "../../platform/failures.ts";
import { ControlsStore } from "./controls-store.ts";

/**
 * Controls and requirements (spec 11, 12): any member changes a control's status, owner and
 * notes; the hub owns every other column. Each change records `control.updated`, and
 * `control-state` recomputes the control from there.
 */

export interface ControlDetail {
  readonly id: string;
  readonly scf_id: string;
  readonly description: string;
  readonly question: string | null;
  readonly objectives: readonly { readonly id: string; readonly text: string }[];
}

export interface RequirementDetail {
  readonly id: string;
  readonly code: string;
  readonly name: string | null;
  readonly text: string | null;
}

export interface ControlChange {
  readonly status?: ControlStatus | undefined;
  readonly not_applicable_reason?: string | null | undefined;
  readonly owner_user_id?: string | null | undefined;
  readonly notes?: string | null | undefined;
}

export interface ControlsService {
  readonly getControl: (actor: Actor, id: string) => Effect.Effect<ControlDetail, ComplianceError>;
  readonly updateControl: (
    actor: Actor,
    id: string,
    input: ControlChange,
  ) => Effect.Effect<{ readonly txid: number }, ComplianceError>;
  readonly getRequirement: (
    actor: Actor,
    id: string,
  ) => Effect.Effect<RequirementDetail, ComplianceError>;
}

export class Controls extends Context.Service<Controls, ControlsService>()(
  "@comp/api/controls/Controls",
) {
  /** Needs `ControlsStore`. */
  static readonly layer = Layer.effect(
    Controls,
    Effect.gen(function* () {
      const store = yield* ControlsStore;

      const getControl = Effect.fn("Controls.getControl")(function* (actor: Actor, id: string) {
        return yield* store.getControl(actor, id);
      }, dieOnStoreError);

      const updateControl = Effect.fn("Controls.updateControl")(function* (
        actor: Actor,
        id: string,
        input: ControlChange,
      ) {
        return txidOf(yield* store.updateControl(actor, id, input));
      }, dieOnStoreError);

      const getRequirement = Effect.fn("Controls.getRequirement")(function* (
        actor: Actor,
        id: string,
      ) {
        return yield* store.getRequirement(actor, id);
      }, dieOnStoreError);

      return Controls.of({ getControl, updateControl, getRequirement });
    }),
  );
}
