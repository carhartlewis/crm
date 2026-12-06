import type {
  PolicyFact,
  PolicyFacts,
  PolicyVersionSource,
  ReviewFrequency,
} from "@comp/core/compliance";
import { Context, Effect, Layer } from "effect";
import { type ComplianceError, txidOf } from "../compliance/context.ts";
import type { Actor } from "../records/record-writes.ts";
import { dieOnStoreError } from "../../platform/failures.ts";
import { PoliciesStore } from "./policies-store.ts";

/**
 * Policies and their versions (spec 4.6, 9.8, 12). Any member drafts; the approver, owners and
 * admins publish or decline; a draft never publishes itself, a drift draft included (spec 9.4).
 * A drift draft (`source = drift`) names the fact it fixes; declining it emits
 * `policy.declined`, which closes the drift task. Publishing supersedes the old
 * version and sets the next review date. Unpublishing takes the published version back to
 * `approved`, so publishing it again keeps its signatures. A member acknowledges the published
 * versions as a `policy_acknowledgement` check on their person.
 */

export interface CreatePolicyInput {
  readonly id: string;
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly owner_user_id?: string | null | undefined;
  readonly approver_user_id?: string | null | undefined;
  readonly review_frequency?: ReviewFrequency | undefined;
}

export interface UpdatePolicyInput {
  readonly classification?: string | undefined;
  readonly audience?: string | undefined;
  readonly name?: string | undefined;
  readonly description?: string | null | undefined;
  readonly owner_user_id?: string | null | undefined;
  readonly approver_user_id?: string | null | undefined;
  readonly review_frequency?: ReviewFrequency | undefined;
  readonly next_review_at?: string | null | undefined;
  readonly controls?:
    | readonly { readonly control_id: string; readonly evidence_code?: string | null | undefined }[]
    | undefined;
  readonly archived?: boolean | undefined;
}

export interface PolicyVersionDetail {
  readonly id: string;
  readonly policy_id: string;
  readonly revision: number;
  readonly status: string;
  readonly source: PolicyVersionSource;
  readonly drift_fact: PolicyFact | null;
  readonly facts: PolicyFacts;
  readonly body: string;
}

export interface DraftVersionInput {
  readonly id: string;
  readonly body: string;
  /**
   * The tool facts the draft's text uses (spec 9.4); publishing copies them to `policy.facts`.
   * Left out, the draft keeps the policy's current facts.
   */
  readonly facts?: PolicyFacts | undefined;
  /**
   * A drift draft: the fact it brings back in line with the tools in use. The version's source is
   * then `drift`, and its facts must give that fact's new value.
   */
  readonly drift_fact?: PolicyFact | undefined;
}

type Written = Effect.Effect<{ readonly txid: number }, ComplianceError>;

export interface PoliciesService {
  readonly create: (actor: Actor, input: CreatePolicyInput) => Written;
  readonly update: (actor: Actor, id: string, input: UpdatePolicyInput) => Written;
  readonly draftVersion: (
    actor: Actor,
    policyId: string,
    input: DraftVersionInput,
    source?: PolicyVersionSource,
  ) => Written;
  readonly workingCopy: (
    actor: Actor,
    id: string,
    base: string,
  ) => Effect.Effect<{ body: string | null; revision: number }, ComplianceError>;
  readonly saveWorkingCopy: (
    actor: Actor,
    id: string,
    base: string,
    input: { body: string; revision: number },
  ) => Written;
  readonly getVersion: (
    actor: Actor,
    policyId: string,
    versionId: string,
  ) => Effect.Effect<PolicyVersionDetail, ComplianceError>;
  readonly publish: (actor: Actor, policyId: string, versionId: string) => Written;
  readonly unpublish: (actor: Actor, policyId: string) => Written;
  readonly decline: (actor: Actor, policyId: string, versionId: string) => Written;
  readonly acknowledge: (actor: Actor, policyId: string) => Written;
}

export class Policies extends Context.Service<Policies, PoliciesService>()(
  "@comp/api/policies/Policies",
) {
  /** Needs `PoliciesStore`. */
  static readonly layer = Layer.effect(
    Policies,
    Effect.gen(function* () {
      const store = yield* PoliciesStore;

      const create = Effect.fn("Policies.create")(function* (
        actor: Actor,
        input: CreatePolicyInput,
      ) {
        return txidOf(yield* store.create(actor, input));
      }, dieOnStoreError);

      const update = Effect.fn("Policies.update")(function* (
        actor: Actor,
        id: string,
        input: UpdatePolicyInput,
      ) {
        return txidOf(yield* store.update(actor, id, input));
      }, dieOnStoreError);

      const draftVersion = Effect.fn("Policies.draftVersion")(function* (
        actor: Actor,
        policyId: string,
        input: DraftVersionInput,
        source?: PolicyVersionSource,
      ) {
        return txidOf(yield* store.draftVersion(actor, policyId, input, source));
      }, dieOnStoreError);

      const workingCopy = Effect.fn("Policies.workingCopy")(function* (
        actor: Actor,
        id: string,
        base: string,
      ) {
        return yield* store.workingCopy(actor, id, base);
      }, dieOnStoreError);

      const saveWorkingCopy = Effect.fn("Policies.saveWorkingCopy")(function* (
        actor: Actor,
        id: string,
        base: string,
        input: { body: string; revision: number },
      ) {
        return txidOf(yield* store.saveWorkingCopy(actor, id, base, input));
      }, dieOnStoreError);

      const getVersion = Effect.fn("Policies.getVersion")(function* (
        actor: Actor,
        policyId: string,
        versionId: string,
      ) {
        return yield* store.getVersion(actor, policyId, versionId);
      }, dieOnStoreError);

      const publish = Effect.fn("Policies.publish")(function* (
        actor: Actor,
        policyId: string,
        versionId: string,
      ) {
        return txidOf(yield* store.publish(actor, policyId, versionId));
      }, dieOnStoreError);

      const unpublish = Effect.fn("Policies.unpublish")(function* (actor: Actor, policyId: string) {
        return txidOf(yield* store.unpublish(actor, policyId));
      }, dieOnStoreError);

      const decline = Effect.fn("Policies.decline")(function* (
        actor: Actor,
        policyId: string,
        versionId: string,
      ) {
        return txidOf(yield* store.decline(actor, policyId, versionId));
      }, dieOnStoreError);

      const acknowledge = Effect.fn("Policies.acknowledge")(function* (
        actor: Actor,
        policyId: string,
      ) {
        return txidOf(yield* store.acknowledge(actor, policyId));
      }, dieOnStoreError);

      return Policies.of({
        create,
        update,
        draftVersion,
        workingCopy,
        saveWorkingCopy,
        getVersion,
        publish,
        unpublish,
        decline,
        acknowledge,
      });
    }),
  );
}
