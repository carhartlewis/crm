import { Layer } from "effect";
import { ComplianceReadsStore } from "../domains/compliance/compliance-reads-store.ts";
import { ComplianceReads } from "../domains/compliance/compliance-reads.ts";
import { ComplianceStore } from "../domains/compliance/compliance-store.ts";
import { Compliance } from "../domains/compliance/compliance.ts";
import { ControlsStore } from "../domains/controls/controls-store.ts";
import { Controls } from "../domains/controls/controls.ts";
import { DevicesStore } from "../domains/devices/devices-store.ts";
import { Devices } from "../domains/devices/devices.ts";
import { EvidenceStore } from "../domains/evidence/evidence-store.ts";
import { Evidence } from "../domains/evidence/evidence.ts";
import { PentestJobs } from "../domains/pentests/pentest-jobs.ts";
import { PentestRecords } from "../domains/pentests/pentest-records.ts";
import { PentestRuns } from "../domains/pentests/pentest-runs.ts";
import { PentestStore } from "../domains/pentests/pentest-store.ts";
import { Pentests } from "../domains/pentests/pentests.ts";
import { PentestRunnerPort } from "../domains/pentests/runner.ts";
import { PeopleStore } from "../domains/people/people-store.ts";
import { People } from "../domains/people/people.ts";
import { PoliciesStore } from "../domains/policies/policies-store.ts";
import { Policies } from "../domains/policies/policies.ts";
import { RisksStore } from "../domains/risks/risks-store.ts";
import { Risks } from "../domains/risks/risks.ts";
import { StructureStore } from "../domains/structure/structure-store.ts";
import { Structure } from "../domains/structure/structure.ts";
import { TasksStore } from "../domains/tasks/tasks-store.ts";
import { Tasks } from "../domains/tasks/tasks.ts";
import { TrustCenterStore } from "../domains/trust-center/trust-center-store.ts";
import { TrustCenter } from "../domains/trust-center/trust-center.ts";
import { VendorDocumentsStore } from "../domains/vendors/vendor-documents-store.ts";
import { VendorDocuments } from "../domains/vendors/vendor-documents.ts";
import { VendorFindingsStore } from "../domains/vendors/vendor-findings-store.ts";
import { VendorFindings } from "../domains/vendors/vendor-findings.ts";
import { VendorLogoStore } from "../domains/vendors/vendor-logos-store.ts";
import { VendorLogos } from "../domains/vendors/vendor-logos.ts";
import { VendorsStore } from "../domains/vendors/vendors-store.ts";
import { Vendors } from "../domains/vendors/vendors.ts";

/** The compliance stores: Postgres adapters over the shared `ComplianceKit` (devices also `Kv`). */
const ComplianceStoresLayer = Layer.mergeAll(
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
);

/** The compliance services, each over its store. */
export const ComplianceServicesLayer = Layer.mergeAll(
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
).pipe(Layer.provide(ComplianceStoresLayer));

/**
 * Vendors, their findings and documents. `VendorLogos` stays exposed: connections ensure a
 * vendor's logo when it connects. The vendor logo backfill runs in `Vendors.layer`'s scope.
 */
export const VendorsLayer = Layer.mergeAll(
  Vendors.layer,
  VendorFindings.layer,
  VendorDocuments.layer,
).pipe(
  Layer.provide([VendorsStore.layer, VendorFindingsStore.layer, VendorDocumentsStore.layer]),
  Layer.provideMerge(VendorLogos.layer),
  Layer.provide(VendorLogoStore.layer),
);

/** Pentests: the member API, and the runs with the `pentests` worker in their scope. */
export const PentestsLayer = Pentests.layer.pipe(
  Layer.provide([PentestRecords.layer, PentestRuns.layer]),
  Layer.provide([PentestStore.layer, PentestRunnerPort.layer, PentestJobs.layer]),
);

/** The compliance domains. Need the shared and platform layers. */
export const ComplianceLayer = Layer.mergeAll(ComplianceServicesLayer, VendorsLayer, PentestsLayer);
