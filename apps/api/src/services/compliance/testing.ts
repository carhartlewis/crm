import { Effect, Layer } from "effect";
import { DesktopCaptures } from "../browser-evidence/desktop-captures-live.ts";
import type { DesktopCaptures as DesktopCaptureJobs } from "../browser-evidence/desktop-jobs.ts";
import { BrowserSignins, type BrowserSigninsService } from "../browser-signins.ts";
import { Compliance, type ComplianceService } from "../Compliance.ts";
import { Controls, type ControlsService } from "../Controls.ts";
import { Devices } from "../devices/Devices.ts";
import type { DevicesService } from "../devices/devices-core.ts";
import { Evidence, type EvidenceService } from "../Evidence.ts";
import { EvidenceCaptures, type EvidenceCapturesService } from "../evidence-captures.ts";
import { People, type PeopleService } from "../People.ts";
import { Pentests } from "../pentests/Pentests.ts";
import type { PentestsApiService } from "../pentests/pentests-api.ts";
import { Policies, type PoliciesService } from "../Policies.ts";
import { Risks, type RisksService } from "../Risks.ts";
import { Tasks, type TasksService } from "../Tasks.ts";
import { TrustCenter, type TrustCenterService } from "../trust-center/TrustCenter.ts";
import { VendorDocuments, type VendorDocumentsService } from "../vendor-documents.ts";
import { VendorFindings, type VendorFindingsService } from "../vendor-findings.ts";
import { Vendors, type VendorsService } from "../Vendors.ts";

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
  Layer.succeed(Controls, unavailable<ControlsService>()),
  Layer.succeed(Evidence, unavailable<EvidenceService>()),
  Layer.succeed(EvidenceCaptures, unavailable<EvidenceCapturesService>()),
  Layer.succeed(Tasks, unavailable<TasksService>()),
  Layer.succeed(People, unavailable<PeopleService>()),
  Layer.succeed(Policies, unavailable<PoliciesService>()),
  Layer.succeed(Vendors, unavailable<VendorsService>()),
  Layer.succeed(Risks, unavailable<RisksService>()),
  Layer.succeed(VendorFindings, unavailable<VendorFindingsService>()),
  Layer.succeed(VendorDocuments, unavailable<VendorDocumentsService>()),
  Layer.succeed(Pentests, unavailable<PentestsApiService>()),
  Layer.succeed(Devices, unavailable<DevicesService>()),
  Layer.succeed(TrustCenter, unavailable<TrustCenterService>()),
  Layer.succeed(BrowserSignins, unavailable<BrowserSigninsService>()),
  Layer.succeed(DesktopCaptures, unavailable<DesktopCaptureJobs>()),
);
