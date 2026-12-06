import { CompApi } from "@comp/core/api";
import { Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { AccountHandlers, SystemHandlers } from "./account-routes.ts";
import { authenticationLayer } from "./authentication.ts";
import { BrowserSigninsHandlers } from "./browser-signin-routes.ts";
import { ChatsHandlers, SidebarHandlers } from "./chat-routes.ts";
import { ComplianceHandlers } from "./compliance-routes.ts";
import { ConnectionsHandlers } from "./connections-routes.ts";
import {
  DeviceAgentHandlers,
  deviceAgentAuthenticationLayer,
  DevicesHandlers,
} from "./device-routes.ts";
import { FieldsHandlers } from "./field-routes.ts";
import { IntelHandlers, MemoryHandlers, SkillsHandlers } from "./knowledge-routes.ts";
import { MailHandlers } from "./mail-routes.ts";
import { PentestsHandlers } from "./pentest-routes.ts";
import { PolicyTemplatesHandlers } from "./policy-templates-routes.ts";
import {
  ActivitiesHandlers,
  CompaniesHandlers,
  ContactsHandlers,
  DealsHandlers,
} from "./record-routes.ts";
import { TrackingHandlers } from "./tracking-routes.ts";
import { TrustCenterHandlers } from "./trust-center-routes.ts";
import { UsageHandlers } from "./usage-routes.ts";
import { WorkflowsHandlers } from "./workflow-routes.ts";
import {
  ExchangeRatesHandlers,
  SavedViewsHandlers,
  WorkspaceSettingsHandlers,
} from "./workspace-routes.ts";

/** The client-safe contract (`CompApi` in `@comp/core/api`): one handler group per API group. */
export const ApiRoutes = HttpApiBuilder.layer(CompApi).pipe(
  Layer.provide([
    UsageHandlers,
    IntelHandlers,
    SystemHandlers,
    AccountHandlers,
    MailHandlers,
    CompaniesHandlers,
    ContactsHandlers,
    DealsHandlers,
    ActivitiesHandlers,
    FieldsHandlers,
    ConnectionsHandlers,
    SkillsHandlers,
    MemoryHandlers,
    ChatsHandlers,
    SidebarHandlers,
    WorkspaceSettingsHandlers,
    ExchangeRatesHandlers,
    SavedViewsHandlers,
    TrackingHandlers,
    WorkflowsHandlers,
    ComplianceHandlers,
    PentestsHandlers,
    DevicesHandlers,
    DeviceAgentHandlers,
    TrustCenterHandlers,
    PolicyTemplatesHandlers,
    BrowserSigninsHandlers,
  ]),
  Layer.provide([authenticationLayer, deviceAgentAuthenticationLayer]),
);
