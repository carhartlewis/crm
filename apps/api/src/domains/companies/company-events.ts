/** Work that follows a committed company write, off the request path. */
import { Context, Effect, Layer } from "effect";
import { makeRunner } from "../../platform/runtime.ts";
import { Hub } from "../hub/hub.ts";
import { Memory } from "../memory/memory.ts";
import type { Actor } from "../records/record-writes.ts";
import { CompanyLogos } from "./company-logos.ts";

export interface CompanyEventsService {
  /**
   * A company was added and its `company.created` workflow event committed (spec 4.5): wake the
   * workflow dispatcher, which starts research and any other workflow on it.
   */
  readonly created: (actor: Actor, companyId: string) => Effect.Effect<void>;
  /** A company was created with a domain, or its domain changed (memory research, ADR 0014). */
  readonly researched: (workspaceId: string, companyId: string) => Effect.Effect<void>;
  /** Its domain was set or changed: copy its logo. `null` clears it. */
  readonly domainChanged: (
    workspaceId: string,
    companyId: string,
    domain: string | null,
  ) => Effect.Effect<void>;
  readonly removed: (workspaceId: string, companyId: string) => Effect.Effect<void>;
}

export class CompanyEvents extends Context.Service<CompanyEvents, CompanyEventsService>()(
  "@comp/api/companies/CompanyEvents",
) {
  /** Each event starts its work in this layer's scope and returns at once. */
  static readonly layer = Layer.effect(
    CompanyEvents,
    Effect.gen(function* () {
      const hub = yield* Hub;
      const memory = yield* Memory;
      const logos = yield* CompanyLogos;
      const runner = yield* makeRunner();

      /** Starts `work` in this layer's scope; a failure is logged under `label`. */
      const background = (label: string, work: Effect.Effect<void, unknown>) =>
        Effect.sync(() => runner.fork(label, work));

      const created = Effect.fn("CompanyEvents.created")(function* () {
        yield* hub.wake();
      });

      const researched = Effect.fn("CompanyEvents.researched")(function* (
        workspaceId: string,
        companyId: string,
      ) {
        yield* background(
          "companies: research failed",
          memory.researchCompany(workspaceId, companyId),
        );
      });

      const domainChanged = Effect.fn("CompanyEvents.domainChanged")(function* (
        workspaceId: string,
        companyId: string,
        domain: string | null,
      ) {
        yield* background(
          "companies: logo copy failed",
          logos.copy(workspaceId, companyId, domain),
        );
      });

      const removed = Effect.fn("CompanyEvents.removed")(function* (
        workspaceId: string,
        companyId: string,
      ) {
        yield* background(
          "companies: memory cleanup failed",
          memory.companyRemoved(workspaceId, companyId),
        );
      });

      return CompanyEvents.of({ created, researched, domainChanged, removed });
    }),
  );
}
