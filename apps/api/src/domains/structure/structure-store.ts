import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "../compliance/compliance-kit.ts";
import type { WriteCall } from "../compliance/context.ts";
import type { Actor } from "../records/record-writes.ts";
import type {
  AddEvidenceItemInput,
  CreateControlInput,
  CreateFrameworkInput,
  LinkedControl,
  LinkInput,
  RequirementInput,
  UpdateControlDefinitionInput,
  UpdateEvidenceItemInput,
  UpdateFrameworkInput,
  UpdateRequirementInput,
} from "./structure.ts";
import { pgStructureStore } from "./structure-store-pg.ts";

/** The port for structure edits (ADR 0067): each call writes in one transaction. */
export interface StructureStoreService {
  readonly createFramework: (
    actor: Actor,
    input: CreateFrameworkInput,
  ) => WriteCall<{
    readonly id: string;
    readonly key: string;
    readonly requirement_ids: readonly string[];
  }>;
  readonly updateFramework: (
    actor: Actor,
    id: string,
    input: UpdateFrameworkInput,
  ) => WriteCall<{ readonly updated: boolean }>;
  readonly addRequirements: (
    actor: Actor,
    frameworkId: string,
    requirements: readonly RequirementInput[],
  ) => WriteCall<{ readonly ids: readonly string[] }>;
  readonly updateRequirement: (
    actor: Actor,
    id: string,
    input: UpdateRequirementInput,
  ) => WriteCall<{ readonly updated: boolean }>;
  readonly removeRequirement: (actor: Actor, id: string) => WriteCall<{ readonly removed: true }>;
  readonly restoreRequirement: (actor: Actor, id: string) => WriteCall<{ readonly restored: true }>;
  readonly linkControls: (
    actor: Actor,
    requirementId: string,
    controls: readonly LinkInput[],
  ) => WriteCall<{ readonly controls: readonly LinkedControl[] }>;
  readonly unlinkControl: (
    actor: Actor,
    requirementId: string,
    controlId: string,
  ) => WriteCall<{ readonly unlinked: true }>;
  readonly createControl: (
    actor: Actor,
    input: CreateControlInput,
  ) => WriteCall<{ readonly id: string; readonly code: string }>;
  readonly updateControlDefinition: (
    actor: Actor,
    id: string,
    input: UpdateControlDefinitionInput,
  ) => WriteCall<{ readonly updated: boolean }>;
  readonly addEvidenceItem: (
    actor: Actor,
    input: AddEvidenceItemInput,
  ) => WriteCall<{ readonly id: string; readonly code: string }>;
  readonly updateEvidenceItem: (
    actor: Actor,
    id: string,
    input: UpdateEvidenceItemInput,
  ) => WriteCall<{ readonly updated: boolean }>;
  readonly unlinkEvidence: (
    actor: Actor,
    evidenceId: string,
    controlId: string,
  ) => WriteCall<{ readonly unlinked: true }>;
}

export class StructureStore extends Context.Service<StructureStore, StructureStoreService>()(
  "@comp/api/structure/StructureStore",
) {
  /** The Postgres adapter; needs `ComplianceKit`. */
  static readonly layer = Layer.effect(
    StructureStore,
    Effect.gen(function* () {
      return pgStructureStore(yield* ComplianceKit);
    }),
  );
}
