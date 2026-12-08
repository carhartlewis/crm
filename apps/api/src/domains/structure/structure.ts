import { Context, Effect, Layer } from "effect";
import type { ComplianceError, WriteCall } from "../compliance/context.ts";
import { dieOnStoreError } from "../../platform/failures.ts";
import { StructureStore, type StructureStoreService } from "./structure-store.ts";

/**
 * Structure edits (ADR 0067): custom frameworks, requirements on any framework, links between
 * requirements and controls, custom controls, and evidence items. Owners and admins only. Each
 * write runs in one transaction with its event, rescores the frameworks it touched, and
 * recomputes the controls it touched, so scope, state and evidence status are right at once.
 * Nothing is hard deleted: a requirement or link is removed with a mark and can be restored.
 */

/** A control a requirement links: a control id, a control's code, or an SCF id to copy in. */
export interface LinkInput {
  readonly control: string;
  readonly relationship?: string | undefined;
  readonly strength?: number | undefined;
}

export interface RequirementInput {
  readonly code: string;
  readonly name?: string | null | undefined;
  readonly text?: string | null | undefined;
  readonly parent_code?: string | null | undefined;
  readonly controls?: readonly LinkInput[] | undefined;
}

export interface CreateFrameworkInput {
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly requirements?: readonly RequirementInput[] | undefined;
}

export interface UpdateFrameworkInput {
  readonly name?: string | undefined;
  readonly description?: string | null | undefined;
}

export interface UpdateRequirementInput {
  readonly code?: string | undefined;
  readonly name?: string | null | undefined;
  readonly text?: string | null | undefined;
  readonly parent_code?: string | null | undefined;
}

export interface CreateControlInput {
  readonly name: string;
  readonly description: string;
  readonly code?: string | undefined;
  readonly domain?: string | undefined;
  readonly weight?: number | undefined;
  readonly cadence?: string | null | undefined;
  readonly question?: string | null | undefined;
}

export interface UpdateControlDefinitionInput {
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly question?: string | null | undefined;
  readonly weight?: number | undefined;
  readonly cadence?: string | null | undefined;
  /** A custom control's new code; a catalog control keeps its SCF id. */
  readonly code?: string | undefined;
}

export interface AddEvidenceItemInput {
  readonly control_ids: readonly string[];
  readonly name: string;
  readonly frequency: string;
  readonly description?: string | null | undefined;
}

export interface UpdateEvidenceItemInput {
  readonly name?: string | undefined;
  readonly description?: string | null | undefined;
  readonly frequency?: string | undefined;
  readonly add_control_ids?: readonly string[] | undefined;
}

/** A linked control as a link write answers it. */
export interface LinkedControl {
  readonly id: string;
  readonly code: string;
}

type Store = StructureStoreService;

/** Each store write's result with its txid, and only refusals in the error channel. */
export type StructureService = {
  readonly [K in keyof Store]: Store[K] extends (...args: infer P) => WriteCall<infer A>
    ? (...args: P) => Effect.Effect<A & { readonly txid: number }, ComplianceError>
    : never;
};

/** A store write as a service method: its result with its txid; a store failure is a defect. */
const method = <P extends readonly unknown[], A extends object>(
  name: string,
  call: (...args: P) => WriteCall<A>,
) =>
  Effect.fn(name)(function* (...args: P) {
    const { result, txid } = yield* call(...args);

    return { ...result, txid };
  }, dieOnStoreError);

export class Structure extends Context.Service<Structure, StructureService>()(
  "@comp/api/structure/Structure",
) {
  /** Needs `StructureStore`. */
  static readonly layer = Layer.effect(
    Structure,
    Effect.gen(function* () {
      const store = yield* StructureStore;

      return Structure.of({
        createFramework: method("Structure.createFramework", store.createFramework),
        updateFramework: method("Structure.updateFramework", store.updateFramework),
        addRequirements: method("Structure.addRequirements", store.addRequirements),
        updateRequirement: method("Structure.updateRequirement", store.updateRequirement),
        removeRequirement: method("Structure.removeRequirement", store.removeRequirement),
        restoreRequirement: method("Structure.restoreRequirement", store.restoreRequirement),
        linkControls: method("Structure.linkControls", store.linkControls),
        unlinkControl: method("Structure.unlinkControl", store.unlinkControl),
        createControl: method("Structure.createControl", store.createControl),
        updateControlDefinition: method(
          "Structure.updateControlDefinition",
          store.updateControlDefinition,
        ),
        addEvidenceItem: method("Structure.addEvidenceItem", store.addEvidenceItem),
        updateEvidenceItem: method("Structure.updateEvidenceItem", store.updateEvidenceItem),
        unlinkEvidence: method("Structure.unlinkEvidence", store.unlinkEvidence),
      });
    }),
  );
}
