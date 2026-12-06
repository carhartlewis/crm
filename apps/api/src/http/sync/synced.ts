import {
  ACTIVITIES_SYNC_PATH,
  CHATS_SYNC_PATH,
  COMPANIES_SYNC_PATH,
  COMPANY_VISITS_SYNC_PATH,
  CONNECTIONS_SYNC_PATH,
  CONTACTS_SYNC_PATH,
  CONTACT_BRIEFS_SYNC_PATH,
  CONTACT_FACTS_SYNC_PATH,
  CONTACT_VISITS_SYNC_PATH,
  CUSTOM_CONNECTORS_SYNC_PATH,
  DEALS_SYNC_PATH,
  DEAL_CONTACTS_SYNC_PATH,
  DIRECTORY_MEMBERS_SYNC_PATH,
  DIRECTORY_USERS_SYNC_PATH,
  DRAFT_STATUS_SYNC_PATH,
  EXCHANGE_RATES_SYNC_PATH,
  FIELD_DEFINITIONS_SYNC_PATH,
  FIELD_OPTIONS_SYNC_PATH,
  FIELD_VALUES_SYNC_PATH,
  MAILBOX_STATUS_SYNC_PATH,
  MEMORY_FACTS_SYNC_PATH,
  MEMORY_SOURCES_SYNC_PATH,
  POLICY_WORKING_COPY_SYNC_PATH,
  SAVED_VIEWS_SYNC_PATH,
  SIDEBAR_SYNC_PATH,
  SKILLS_SYNC_PATH,
  USAGE_COSTS_SYNC_PATH,
  USAGE_SYNC_PATH,
  WORKFLOWS_SYNC_PATH,
  WORKFLOW_RUNS_SYNC_PATH,
  WORKFLOW_RUN_ITEMS_SYNC_PATH,
  WORKFLOW_RUN_STEPS_SYNC_PATH,
  WORKFLOW_STEP_ITEMS_SYNC_PATH,
  WORKFLOW_STEP_RUNS_SYNC_PATH,
  WORKFLOW_TRIGGERS_SYNC_PATH,
  WORKFLOW_VERSIONS_SYNC_PATH,
  WORKSPACE_DIRECTORY_SYNC_PATH,
  WORKSPACE_SETTINGS_SYNC_PATH,
} from "@comp/core/api";
import type { HttpRouter } from "effect/http";
import { COMPLIANCE_SYNCED, complianceSync } from "./compliance-shapes.ts";
import {
  activitiesSync,
  chatsSync,
  companiesSync,
  connectionsSync,
  contactBriefsSync,
  contactFactsSync,
  contactsSync,
  customConnectorsSync,
  dealContactsSync,
  dealsSync,
  exchangeRatesSync,
  fieldDefinitionsSync,
  fieldOptionsSync,
  fieldValuesSync,
  memoryFactsSync,
  memorySourcesSync,
  policyWorkingCopySync,
  recordVisitsSync,
  savedViewsSync,
  sidebarSync,
  skillsSync,
  usageCostsSync,
  usageSync,
  workspaceSettingsSync,
} from "./record-shapes.ts";
import type { SyncSpec } from "./electric-proxy.ts";
import {
  runIdOf,
  workflowRunItemsSync,
  workflowRunStepsSync,
  workflowRunsSync,
  workflowStepItemsSync,
  workflowStepRunsSync,
  workflowTriggersSync,
  workflowVersionsSync,
  workflowsSync,
} from "./workflow-shapes.ts";

/**
 * Synced tables: each proxy path and the shape it serves for a verified workspace and user.
 * A table needs a migration-free setup only: Electric sets REPLICA IDENTITY FULL itself. A shape
 * about one record reads its id from the query (`?run=`) and returns null when it is malformed.
 */
export const synced: ReadonlyArray<
  readonly [
    HttpRouter.PathInput,
    (workspaceId: string, userId: string, query: URLSearchParams) => SyncSpec | null,
  ]
> = [
  [
    WORKSPACE_DIRECTORY_SYNC_PATH,
    (_workspace, user) => ({
      table: "workspace",
      where: 'id IN (SELECT "organizationId" FROM member WHERE "userId" = $1)',
      params: [user],
      columns: ["id", "name", "website", "logo"],
    }),
  ],
  [
    DIRECTORY_MEMBERS_SYNC_PATH,
    (workspace) => ({
      table: "member",
      where: '"organizationId" = $1',
      params: [workspace],
      columns: ["id", '"userId"', "role"],
    }),
  ],
  [
    DIRECTORY_USERS_SYNC_PATH,
    (workspace) => ({
      table: "user",
      where: 'id IN (SELECT "userId" FROM member WHERE "organizationId" = $1)',
      params: [workspace],
      columns: ["id", "name", "image"],
    }),
  ],
  [
    MAILBOX_STATUS_SYNC_PATH,
    (_workspace, user) => ({
      table: "mailbox",
      where: "user_id = $1",
      params: [user],
      columns: ["id", "status", "updated_at", "granted_scopes"],
    }),
  ],
  [
    DRAFT_STATUS_SYNC_PATH,
    (workspace, user) => ({
      table: "outbound_email",
      where: "workspace_id = $1 AND created_by_id = $2",
      params: [workspace, user],
      columns: ["id", "status", "updated_at"],
    }),
  ],
  [
    COMPANY_VISITS_SYNC_PATH,
    (workspace, _user, query) => recordVisitsSync(workspace, "company", query),
  ],
  [
    CONTACT_VISITS_SYNC_PATH,
    (workspace, _user, query) => recordVisitsSync(workspace, "contact", query),
  ],
  [COMPANIES_SYNC_PATH, (workspaceId) => companiesSync(workspaceId)],
  [CONTACTS_SYNC_PATH, (workspaceId) => contactsSync(workspaceId)],
  [DEALS_SYNC_PATH, (workspaceId) => dealsSync(workspaceId)],
  [DEAL_CONTACTS_SYNC_PATH, (workspaceId) => dealContactsSync(workspaceId)],
  [ACTIVITIES_SYNC_PATH, (workspaceId) => activitiesSync(workspaceId)],
  [FIELD_DEFINITIONS_SYNC_PATH, (workspaceId) => fieldDefinitionsSync(workspaceId)],
  [FIELD_OPTIONS_SYNC_PATH, (workspaceId) => fieldOptionsSync(workspaceId)],
  [FIELD_VALUES_SYNC_PATH, (workspaceId) => fieldValuesSync(workspaceId)],
  [CONNECTIONS_SYNC_PATH, (workspaceId, userId) => connectionsSync(workspaceId, userId)],
  [CUSTOM_CONNECTORS_SYNC_PATH, (workspaceId) => customConnectorsSync(workspaceId)],
  [SKILLS_SYNC_PATH, (workspaceId) => skillsSync(workspaceId)],
  [MEMORY_SOURCES_SYNC_PATH, (workspaceId) => memorySourcesSync(workspaceId)],
  [MEMORY_FACTS_SYNC_PATH, (workspaceId) => memoryFactsSync(workspaceId)],
  [CHATS_SYNC_PATH, (workspaceId, userId) => chatsSync(workspaceId, userId)],
  [SIDEBAR_SYNC_PATH, (workspaceId, userId) => sidebarSync(workspaceId, userId)],
  [WORKSPACE_SETTINGS_SYNC_PATH, (workspaceId) => workspaceSettingsSync(workspaceId)],
  [EXCHANGE_RATES_SYNC_PATH, (workspaceId) => exchangeRatesSync(workspaceId)],
  [SAVED_VIEWS_SYNC_PATH, (workspaceId, userId) => savedViewsSync(workspaceId, userId)],
  [CONTACT_FACTS_SYNC_PATH, (workspaceId) => contactFactsSync(workspaceId)],
  [CONTACT_BRIEFS_SYNC_PATH, (workspaceId) => contactBriefsSync(workspaceId)],
  [USAGE_SYNC_PATH, (workspaceId) => usageSync(workspaceId)],
  [USAGE_COSTS_SYNC_PATH, (workspaceId, userId) => usageCostsSync(workspaceId, userId)],
  [WORKFLOWS_SYNC_PATH, (workspaceId) => workflowsSync(workspaceId)],
  [WORKFLOW_TRIGGERS_SYNC_PATH, (workspaceId) => workflowTriggersSync(workspaceId)],
  [WORKFLOW_RUNS_SYNC_PATH, (workspaceId) => workflowRunsSync(workspaceId)],
  [WORKFLOW_STEP_RUNS_SYNC_PATH, (workspaceId) => workflowStepRunsSync(workspaceId)],
  [WORKFLOW_STEP_ITEMS_SYNC_PATH, (workspaceId) => workflowStepItemsSync(workspaceId)],
  [WORKFLOW_VERSIONS_SYNC_PATH, (workspaceId) => workflowVersionsSync(workspaceId)],
  [
    WORKFLOW_RUN_STEPS_SYNC_PATH,
    (workspaceId, _userId, query) => {
      const runId = runIdOf(query);

      return runId ? workflowRunStepsSync(workspaceId, runId) : null;
    },
  ],
  [
    WORKFLOW_RUN_ITEMS_SYNC_PATH,
    (workspaceId, _userId, query) => {
      const runId = runIdOf(query);

      return runId ? workflowRunItemsSync(workspaceId, runId) : null;
    },
  ],
  [
    POLICY_WORKING_COPY_SYNC_PATH,
    (workspace, _user, query) => policyWorkingCopySync(workspace, query),
  ],
  ...COMPLIANCE_SYNCED.map(
    (entry) => [entry.path, (workspaceId: string) => complianceSync(entry, workspaceId)] as const,
  ),
];
