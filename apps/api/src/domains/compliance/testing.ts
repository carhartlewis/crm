import { type BatchKv, createMemoryKv } from "@comp/core/kv";
import { Clock, Effect, Layer } from "effect";
import {
  DesktopCaptures,
  type DesktopCapturesService,
} from "../browser-evidence/desktop/desktop-captures.ts";
import { BrowserSignins, type BrowserSigninsService } from "../browser-signins/browser-signins.ts";
import { Kv } from "../../platform/kv.ts";
import { Compliance, type ComplianceService } from "./compliance.ts";
import { ComplianceKit } from "./compliance-kit.ts";
import { ComplianceReads, type ComplianceReadsService } from "./compliance-reads.ts";
import { ComplianceReadsStore } from "./compliance-reads-store.ts";
import { ComplianceStore } from "./compliance-store.ts";
import type { ComplianceDeps } from "./context-pg.ts";
import { ControlsStore } from "../controls/controls-store.ts";
import { DevicesStore } from "../devices/devices-store.ts";
import { EvidenceStore } from "../evidence/evidence-store.ts";
import { PeopleStore } from "../people/people-store.ts";
import { PoliciesStore } from "../policies/policies-store.ts";
import { RisksStore } from "../risks/risks-store.ts";
import { TasksStore } from "../tasks/tasks-store.ts";
import { TrustCenterStore } from "../trust-center/trust-center-store.ts";
import { Controls, type ControlsService } from "../controls/controls.ts";
import { Devices, type DevicesService } from "../devices/devices.ts";
import { Evidence, type EvidenceService } from "../evidence/evidence.ts";
import {
  EvidenceCaptures,
  type EvidenceCapturesService,
} from "../browser-evidence/captures/evidence-captures.ts";
import { People, type PeopleService } from "../people/people.ts";
import { Pentests } from "../pentests/pentests.ts";
import { Policies, type PoliciesService } from "../policies/policies.ts";
import { Risks, type RisksService } from "../risks/risks.ts";
import { StructureStore } from "../structure/structure-store.ts";
import { Structure, type StructureService } from "../structure/structure.ts";
import { Tasks, type TasksService } from "../tasks/tasks.ts";
import { TrustCenter, type TrustCenterService } from "../trust-center/trust-center.ts";
import { VendorDocuments, type VendorDocumentsService } from "../vendors/vendor-documents.ts";
import { VendorFindings, type VendorFindingsService } from "../vendors/vendor-findings.ts";
import { Vendors, type VendorsService } from "../vendors/vendors.ts";

/**
 * The compliance services for route tests that do not exercise them: every call dies. They
 * only complete the route layer.
 */
function unavailable<S extends object>(): S {
  // SAFETY: every property read answers a function that returns a failing Effect, which is the
  // shape of every method of the compliance services.
  return new Proxy({}, { get: () => () => Effect.die("Compliance is not under test here.") }) as S;
}

export const ComplianceUnavailable = Layer.mergeAll(
  Layer.succeed(Compliance, unavailable<ComplianceService>()),
  Layer.succeed(ComplianceReads, unavailable<ComplianceReadsService>()),
  Layer.succeed(Controls, unavailable<ControlsService>()),
  Layer.succeed(Evidence, unavailable<EvidenceService>()),
  Layer.succeed(EvidenceCaptures, unavailable<EvidenceCapturesService>()),
  Layer.succeed(Tasks, unavailable<TasksService>()),
  Layer.succeed(People, unavailable<PeopleService>()),
  Layer.succeed(Policies, unavailable<PoliciesService>()),
  Layer.succeed(Vendors, unavailable<VendorsService>()),
  Layer.succeed(Risks, unavailable<RisksService>()),
  Layer.succeed(Structure, unavailable<StructureService>()),
  Layer.succeed(VendorFindings, unavailable<VendorFindingsService>()),
  Layer.succeed(VendorDocuments, unavailable<VendorDocumentsService>()),
  Layer.succeed(Pentests, unavailable<Pentests["Service"]>()),
  Layer.succeed(Devices, unavailable<DevicesService>()),
  Layer.succeed(TrustCenter, unavailable<TrustCenterService>()),
  Layer.succeed(BrowserSignins, unavailable<BrowserSigninsService>()),
  Layer.succeed(DesktopCaptures, unavailable<DesktopCapturesService>()),
);

/**
 * Every compliance service over its Postgres store and hand-made `deps`, for integration tests.
 * Enrolment codes go to `kv`, a memory KV on `deps.now` unless given.
 */
export const complianceLayer = (
  deps: ComplianceDeps,
  kv: BatchKv = createMemoryKv(() => deps.now().getTime()),
) =>
  Layer.mergeAll(
    Compliance.layer,
    ComplianceReads.layer,
    Controls.layer,
    Evidence.layer,
    People.layer,
    Policies.layer,
    Risks.layer,
    Structure.layer,
    Tasks.layer,
    TrustCenter.layer,
    Devices.layer,
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        ComplianceStore.layer,
        ComplianceReadsStore.layer,
        ControlsStore.layer,
        EvidenceStore.layer,
        PeopleStore.layer,
        PoliciesStore.layer,
        RisksStore.layer,
        StructureStore.layer,
        TasksStore.layer,
        TrustCenterStore.layer,
        DevicesStore.layer,
      ),
    ),
    Layer.provide(Layer.mergeAll(Layer.succeed(ComplianceKit, deps), Layer.succeed(Kv, kv))),
  );

/** A `Clock` whose time is `now()`; sleeps and monotonic time stay the live clock's. */
const clockOf = (now: () => Date, live: Clock.Clock): Clock.Clock => ({
  currentTimeMillisUnsafe: () => now().getTime(),
  currentTimeMillis: Effect.sync(() => now().getTime()),
  currentTimeNanosUnsafe: () => BigInt(now().getTime()) * 1_000_000n,
  currentTimeNanos: Effect.sync(() => BigInt(now().getTime()) * 1_000_000n),
  monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
  monotonicTimeNanos: live.monotonicTimeNanos,
  sleep: (duration) => live.sleep(duration),
});

/** The service with every method's effect on `clock`, however the test runs it. */
function onClock<S extends object>(service: S, clock: Clock.Clock): S {
  // SAFETY: every method of a compliance service returns an Effect; providing the clock keeps
  // its success, error and (empty) requirements.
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
 * The compliance services for an integration test, over their Postgres stores and hand-made
 * `deps`. Their time is `deps.now()` however the test runs their effects, so a test moves time
 * through its own `deps.now`.
 */
export function complianceServices(deps: ComplianceDeps, kv?: BatchKv) {
  const clock = clockOf(deps.now, Clock.Clock.defaultValue());

  return Effect.runSync(
    Effect.gen(function* () {
      return {
        compliance: onClock(yield* Compliance, clock),
        reads: onClock(yield* ComplianceReads, clock),
        controls: onClock(yield* Controls, clock),
        evidence: onClock(yield* Evidence, clock),
        people: onClock(yield* People, clock),
        policies: onClock(yield* Policies, clock),
        risks: onClock(yield* Risks, clock),
        structure: onClock(yield* Structure, clock),
        tasks: onClock(yield* Tasks, clock),
        trustCenter: onClock(yield* TrustCenter, clock),
        devices: onClock(yield* Devices, clock),
      };
    }).pipe(Effect.provide(complianceLayer(deps, kv))),
  );
}
