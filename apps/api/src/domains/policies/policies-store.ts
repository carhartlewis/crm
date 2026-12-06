import type { PolicyVersionSource } from "@comp/core/compliance";
import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "../compliance/compliance-kit.ts";
import type { StoreCall, WriteCall } from "../compliance/context.ts";
import type { Actor } from "../records/record-writes.ts";
import type {
  CreatePolicyInput,
  DraftVersionInput,
  PolicyVersionDetail,
  UpdatePolicyInput,
} from "./policies.ts";
import { pgPoliciesStore } from "./policies-store-pg.ts";

/** The port for policies and their versions: each call reads or writes in one transaction. */
export interface PoliciesStoreService {
  readonly create: (actor: Actor, input: CreatePolicyInput) => WriteCall<void>;
  readonly update: (actor: Actor, id: string, input: UpdatePolicyInput) => WriteCall<void>;
  readonly draftVersion: (
    actor: Actor,
    policyId: string,
    input: DraftVersionInput,
    source?: PolicyVersionSource,
  ) => WriteCall<void>;
  readonly workingCopy: (
    actor: Actor,
    id: string,
    base: string,
  ) => StoreCall<{ body: string | null; revision: number }>;
  readonly saveWorkingCopy: (
    actor: Actor,
    id: string,
    base: string,
    input: { body: string; revision: number },
  ) => WriteCall<void>;
  readonly getVersion: (
    actor: Actor,
    policyId: string,
    versionId: string,
  ) => StoreCall<PolicyVersionDetail>;
  readonly publish: (actor: Actor, policyId: string, versionId: string) => WriteCall<void>;
  readonly unpublish: (actor: Actor, policyId: string) => WriteCall<void>;
  readonly decline: (actor: Actor, policyId: string, versionId: string) => WriteCall<void>;
  readonly acknowledge: (actor: Actor, policyId: string) => WriteCall<void>;
}

export class PoliciesStore extends Context.Service<PoliciesStore, PoliciesStoreService>()(
  "@comp/api/policies/PoliciesStore",
) {
  /** The Postgres adapter; needs `ComplianceKit`. */
  static readonly layer = Layer.effect(
    PoliciesStore,
    Effect.gen(function* () {
      return pgPoliciesStore(yield* ComplianceKit);
    }),
  );
}
