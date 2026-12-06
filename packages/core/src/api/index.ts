import { HttpApi } from "effect/http-api";
import { AccountApi } from "./account.ts";
import { ActivitiesApi } from "./activities.ts";
import { BrowserSigninsApi } from "./browser-signins.ts";
import { ChatsApi } from "./chats.ts";
import { CompaniesApi } from "./companies.ts";
import { ConnectionsApi } from "./connections.ts";
import { ContactsApi } from "./contacts.ts";
import { ControlLinksApi } from "./control-links.ts";
import { ControlsApi } from "./controls.ts";
import { DealsApi } from "./deals.ts";
import { DeviceAgentApi } from "./device-agent.ts";
import { DevicesApi } from "./devices.ts";
import { EvidenceApi } from "./evidence.ts";
import { ExchangeRatesApi } from "./exchange-rates.ts";
import { FieldsApi } from "./fields.ts";
import { FrameworksApi } from "./frameworks.ts";
import { IntelApi } from "./intel.ts";
import { MailApi } from "./mail.ts";
import { MemoryApi } from "./memory.ts";
import { PentestsApi } from "./pentests.ts";
import { PeopleApi } from "./people.ts";
import { PoliciesApi } from "./policies.ts";
import { PolicyTemplatesApi } from "./policy-templates.ts";
import { RisksApi } from "./risks.ts";
import { SavedViewsApi } from "./saved-views.ts";
import { SidebarApi } from "./sidebar.ts";
import { SkillsApi } from "./skills.ts";
import { SystemApi } from "./system.ts";
import { TasksApi } from "./tasks.ts";
import { TrackingApi } from "./tracking.ts";
import { TrustCenterApi } from "./trust-center.ts";
import { UsageApi } from "./usage.ts";
import { VendorDocumentsApi } from "./vendor-documents.ts";
import { VendorFindingsApi } from "./vendor-findings.ts";
import { VendorsApi } from "./vendors.ts";
import { WorkflowsApi } from "./workflows.ts";
import { WorkspaceSettingsApi } from "./workspace-settings.ts";

/**
 * Shared API contract. Client-safe: schemas and endpoint definitions only. The
 * server implementation lives in `apps/api`; `apps/web` derives a typed client.
 */

export * from "./account.ts";

export * from "./activities.ts";

export * from "./authentication.ts";

export * from "./browser-signins.ts";

export * from "./chats.ts";

export * from "./companies.ts";

export * from "./compliance-groups.ts";

export * from "./compliance-shapes.ts";

export * from "./connections.ts";

export * from "./contacts.ts";

export * from "./control-links.ts";

export * from "./controls.ts";

export * from "./record-shapes.ts";

export * from "./deals.ts";

export * from "./device-agent.ts";

export * from "./devices.ts";

export * from "./errors.ts";

export * from "./evidence.ts";

export * from "./exchange-rates.ts";

export * from "./fields.ts";

export * from "./frameworks.ts";

export * from "./intel.ts";

export * from "./mail.ts";

export * from "./memory.ts";

export * from "./pentests.ts";

export * from "./people.ts";

export * from "./policies.ts";

export * from "./policy-templates.ts";

export * from "./risks.ts";

export * from "./saved-views.ts";

export * from "./sidebar.ts";

export * from "./skills.ts";

export * from "./system.ts";

export * from "./tasks.ts";

export * from "./tracking.ts";

export * from "./trust-center.ts";

export * from "./usage.ts";

export * from "./vendor-documents.ts";

export * from "./vendor-findings.ts";

export * from "./vendor-integrations.ts";

export * from "./vendors.ts";

export * from "./workflow-graph.ts";

export * from "./workflow-runs.ts";

export * from "./workflow-versions.ts";

export * from "./workflows.ts";

export * from "./workspace-settings.ts";

export { ComplianceFile } from "./compliance-common.ts";

export { TxId } from "./record-endpoints.ts";

export class CompApi extends HttpApi.make("comp")
  .add(MailApi)
  .add(UsageApi)
  .add(IntelApi)
  .add(FieldsApi)
  .add(SystemApi)
  .add(AccountApi)
  .add(CompaniesApi)
  .add(ContactsApi)
  .add(DealsApi)
  .add(ActivitiesApi)
  .add(ConnectionsApi)
  .add(SkillsApi)
  .add(MemoryApi)
  .add(ChatsApi)
  .add(SidebarApi)
  .add(WorkspaceSettingsApi)
  .add(ExchangeRatesApi)
  .add(SavedViewsApi)
  .add(TrackingApi)
  .add(WorkflowsApi)
  .add(FrameworksApi)
  .add(ControlsApi)
  .add(EvidenceApi)
  .add(TasksApi)
  .add(PeopleApi)
  .add(PoliciesApi)
  .add(VendorsApi)
  .add(RisksApi)
  .add(VendorFindingsApi)
  .add(ControlLinksApi)
  .add(VendorDocumentsApi)
  .add(PentestsApi)
  .add(DevicesApi)
  .add(DeviceAgentApi)
  .add(TrustCenterApi)
  .add(PolicyTemplatesApi)
  .add(BrowserSigninsApi)
  .prefix("/api") {}
