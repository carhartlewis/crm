/**
 * Companies written through the API, and the workspace's company field rules. Every write checks
 * the caller's workspace, runs in one transaction and returns its txid (ADR 0012).
 */
import type { Invalid, NoActiveWorkspace, NotFound } from "@comp/core/api";
import type { ProfileKey, ProfileRules } from "@comp/core/company-profile";
import { Context, Effect, Layer } from "effect";
import type { Actor, PatchInput, TxId } from "../records/record-writes.ts";
import { RecordStore } from "../records/records-store.ts";
import { makeProfiles, normalizeHistoricalProfiles } from "./company-profiles.ts";
import { makeCompanyWrites } from "./company-writes.ts";

export type { Actor } from "../records/record-writes.ts";

export interface CompaniesService {
  readonly profileRules: (actor: Actor) => Effect.Effect<ProfileRules, NoActiveWorkspace>;
  readonly saveProfile: (
    actor: Actor,
    input: {
      workspaceId: string;
      key: ProfileKey;
      options: readonly string[] | null;
      previous: readonly string[] | null;
      rename?: { readonly from: string; readonly to: string } | undefined;
    },
  ) => Effect.Effect<TxId, Invalid | NoActiveWorkspace>;
  /** The verified workspace for the shape proxy; `requested` must equal the active workspace. */
  readonly workspaceFor: (
    actor: Actor,
    requested: string | null,
  ) => Effect.Effect<string, NoActiveWorkspace>;
  readonly create: (
    actor: Actor,
    input: {
      id: string;
      name: string;
      domain: string | null;
      owner_id?: string | null | undefined;
    },
  ) => Effect.Effect<TxId, NoActiveWorkspace | Invalid>;
  readonly update: (
    actor: Actor,
    id: string,
    input: PatchInput,
  ) => Effect.Effect<TxId, NoActiveWorkspace | Invalid | NotFound>;
  readonly remove: (actor: Actor, id: string) => Effect.Effect<TxId, NoActiveWorkspace | NotFound>;
  /** Copies the logo again and refreshes website research; `queued` false without a domain. */
  readonly enrich: (
    actor: Actor,
    id: string,
  ) => Effect.Effect<{ queued: boolean }, NoActiveWorkspace | NotFound>;
}

export class Companies extends Context.Service<Companies, CompaniesService>()(
  "@comp/api/companies/Companies",
) {
  /**
   * Needs `RecordStore` and `CompanyEvents`. Brings companies from before field rules in line
   * once, in the background, when the API starts.
   */
  static readonly layer = Layer.effect(
    Companies,
    Effect.gen(function* () {
      const store = yield* RecordStore;
      const profiles = yield* makeProfiles;
      const writes = yield* makeCompanyWrites;

      yield* normalizeHistoricalProfiles(store).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("companies: normalizing historical profiles failed", cause),
        ),
        Effect.forkScoped,
      );

      return Companies.of({ ...profiles, ...writes });
    }),
  );
}
