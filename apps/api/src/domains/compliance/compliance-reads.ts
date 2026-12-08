import { Context, Effect, Layer } from "effect";
import type { Actor } from "../records/record-writes.ts";
import { dieOnStoreError, type StoreError } from "../../platform/failures.ts";
import {
  ComplianceReadsStore,
  type ComplianceReadsStoreService,
} from "./compliance-reads-store.ts";

/**
 * The reads the agent's `comp__` tools answer with (spec 11): small, definite rows, with times
 * as ISO strings. Scores come from the same `@comp/compliance/score` functions as the browser.
 * A store failure is a defect; a refusal (`NotFound`, `NoActiveWorkspace`) reaches the tool.
 */

export type { ControlFilter } from "./reads/framework-reads-pg.ts";

export type { RequirementsFilter } from "./reads/requirement-reads-pg.ts";

type Store = ComplianceReadsStoreService;

/** The store's reads without `StoreError`. */
export type ComplianceReadsService = {
  readonly [K in keyof Store]: Store[K] extends (
    ...args: infer P
  ) => Effect.Effect<infer A, infer E>
    ? (...args: P) => Effect.Effect<A, Exclude<E, StoreError>>
    : never;
};

type Args<K extends keyof Store> = Parameters<Store[K]>;

export class ComplianceReads extends Context.Service<ComplianceReads, ComplianceReadsService>()(
  "@comp/api/compliance/ComplianceReads",
) {
  /** Needs `ComplianceReadsStore`. */
  static readonly layer = Layer.effect(
    ComplianceReads,
    Effect.gen(function* () {
      const store = yield* ComplianceReadsStore;

      return ComplianceReads.of({
        frameworks: Effect.fn("ComplianceReads.frameworks")(function* (actor: Actor) {
          return yield* store.frameworks(actor);
        }, dieOnStoreError),
        frameworkScore: Effect.fn("ComplianceReads.frameworkScore")(function* (
          ...args: Args<"frameworkScore">
        ) {
          return yield* store.frameworkScore(...args);
        }, dieOnStoreError),
        requirements: Effect.fn("ComplianceReads.requirements")(function* (
          ...args: Args<"requirements">
        ) {
          return yield* store.requirements(...args);
        }, dieOnStoreError),
        controls: Effect.fn("ComplianceReads.controls")(function* (...args: Args<"controls">) {
          return yield* store.controls(...args);
        }, dieOnStoreError),
        evidence: Effect.fn("ComplianceReads.evidence")(function* (...args: Args<"evidence">) {
          return yield* store.evidence(...args);
        }, dieOnStoreError),
        scfDomains: Effect.fn("ComplianceReads.scfDomains")(function* (actor: Actor) {
          return yield* store.scfDomains(actor);
        }, dieOnStoreError),
        control: Effect.fn("ComplianceReads.control")(function* (...args: Args<"control">) {
          return yield* store.control(...args);
        }, dieOnStoreError),
        searchScf: Effect.fn("ComplianceReads.searchScf")(function* (...args: Args<"searchScf">) {
          return yield* store.searchScf(...args);
        }, dieOnStoreError),
        tasks: Effect.fn("ComplianceReads.tasks")(function* (...args: Args<"tasks">) {
          return yield* store.tasks(...args);
        }, dieOnStoreError),
        people: Effect.fn("ComplianceReads.people")(function* (...args: Args<"people">) {
          return yield* store.people(...args);
        }, dieOnStoreError),
        policies: Effect.fn("ComplianceReads.policies")(function* (actor: Actor) {
          return yield* store.policies(actor);
        }, dieOnStoreError),
        policy: Effect.fn("ComplianceReads.policy")(function* (...args: Args<"policy">) {
          return yield* store.policy(...args);
        }, dieOnStoreError),
        vendors: Effect.fn("ComplianceReads.vendors")(function* (actor: Actor) {
          return yield* store.vendors(actor);
        }, dieOnStoreError),
        vendor: Effect.fn("ComplianceReads.vendor")(function* (...args: Args<"vendor">) {
          return yield* store.vendor(...args);
        }, dieOnStoreError),
        risks: Effect.fn("ComplianceReads.risks")(function* (...args: Args<"risks">) {
          return yield* store.risks(...args);
        }, dieOnStoreError),
        risk: Effect.fn("ComplianceReads.risk")(function* (...args: Args<"risk">) {
          return yield* store.risk(...args);
        }, dieOnStoreError),
      });
    }),
  );
}
