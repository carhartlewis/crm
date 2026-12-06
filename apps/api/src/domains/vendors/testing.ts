import { Clock, Context, Effect, Layer, Scope } from "effect";
import { ComplianceKit } from "../compliance/compliance-kit.ts";
import type { ComplianceDeps } from "../compliance/context-pg.ts";
import { VendorDocuments } from "./vendor-documents.ts";
import { VendorDocumentsStore } from "./vendor-documents-store.ts";
import { VendorFindings } from "./vendor-findings.ts";
import { VendorFindingsStore } from "./vendor-findings-store.ts";
import { VendorLogos, type VendorLogosService } from "./vendor-logos.ts";
import { Vendors } from "./vendors.ts";
import { VendorsStore } from "./vendors-store.ts";

/** Logo copies that do nothing, for tests that do not look at logos. */
export const noVendorLogos: VendorLogosService = {
  ensure: () => Effect.void,
  backfill: () => Effect.void,
};

/** A `Clock` whose time is `now()`; sleeps and monotonic time stay the live clock's. */
const clockOf = (now: () => Date): Clock.Clock => {
  const live = Clock.Clock.defaultValue();

  return {
    currentTimeMillisUnsafe: () => now().getTime(),
    currentTimeMillis: Effect.sync(() => now().getTime()),
    currentTimeNanosUnsafe: () => BigInt(now().getTime()) * 1_000_000n,
    currentTimeNanos: Effect.sync(() => BigInt(now().getTime()) * 1_000_000n),
    monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: live.monotonicTimeNanos,
    sleep: (duration) => live.sleep(duration),
  };
};

/** The service with every method's effect on `clock`, however the test runs it. */
function onClock<S extends object>(service: S, clock: Clock.Clock): S {
  // SAFETY: every method of a vendor service returns an Effect; providing the clock keeps its
  // success, error and (empty) requirements.
  return Object.fromEntries(
    Object.entries(service).map(([name, method]) => [
      name,
      (...args: unknown[]) =>
        (method as (...args: unknown[]) => Effect.Effect<unknown, unknown>)(...args).pipe(
          Effect.provideService(Clock.Clock, clock),
        ),
    ]),
  ) as S;
}

/**
 * The vendor services for an integration test, from their layers over their Postgres stores and
 * hand-made `deps`. Their time is `deps.now()`, so a test moves time through its own `deps.now`.
 * Logo copies go to `logos` (none by default); a copy runs after its write, in the background.
 */
export function vendorServices(deps: ComplianceDeps, logos: VendorLogosService = noVendorLogos) {
  const layer = Layer.mergeAll(Vendors.layer, VendorFindings.layer, VendorDocuments.layer).pipe(
    Layer.provide(
      Layer.mergeAll(
        VendorsStore.layer,
        VendorFindingsStore.layer,
        VendorDocumentsStore.layer,
        Layer.succeed(VendorLogos, logos),
      ),
    ),
    Layer.provide(Layer.succeed(ComplianceKit, deps)),
  );

  // The layers' scope stays open for the test run, so logo copies forked after a write run.
  const context = Effect.runSync(
    Effect.flatMap(Scope.make(), (scope) => Layer.buildWithScope(layer, scope)),
  );

  const clock = clockOf(deps.now);

  return {
    vendors: onClock(Context.get(context, Vendors), clock),
    findings: onClock(Context.get(context, VendorFindings), clock),
    documents: onClock(Context.get(context, VendorDocuments), clock),
  };
}
