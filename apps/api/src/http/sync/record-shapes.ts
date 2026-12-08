import { ID_PREFIXES, isRecordId } from "@comp/core/ids";
import type { SyncSpec } from "./electric-proxy.ts";

/** The CRM's shapes: records, fields, chats, memory, skills, settings and usage. */

/** Companies of one workspace. The workspace id is bound as a parameter, never spliced in. */
export function companiesSync(workspaceId: string): SyncSpec {
  return { table: "company", where: "workspace_id = $1", params: [workspaceId] };
}

/** Contacts of one workspace. */
export function contactsSync(workspaceId: string): SyncSpec {
  return { table: "contact", where: "workspace_id = $1", params: [workspaceId] };
}

/** Deals of one workspace. */
export function dealsSync(workspaceId: string): SyncSpec {
  return { table: "deal", where: "workspace_id = $1", params: [workspaceId] };
}

/** Who is on each deal in one workspace (the row carries its workspace, so no join). */
export function dealContactsSync(workspaceId: string): SyncSpec {
  return { table: "deal_contact", where: "workspace_id = $1", params: [workspaceId] };
}

/** Activity of one workspace: notes, calls, emails, meetings, tasks and stage changes. */
export function activitiesSync(workspaceId: string): SyncSpec {
  return { table: "activity", where: "workspace_id = $1", params: [workspaceId] };
}

/**
 * One workspace's connections (`user_id` null) and the user's own personal ones (spec 5.5).
 * `credentials` (sealed upstream tokens and keys) is left out, so it never reaches a browser.
 */
export function connectionsSync(workspaceId: string, userId: string): SyncSpec {
  return {
    table: "connection",
    where: "workspace_id = $1 AND (user_id IS NULL OR user_id = $2)",
    params: [workspaceId, userId],
    columns: [
      "id",
      "workspace_id",
      "vendor_id",
      "integration",
      "user_id",
      "key",
      "account_key",
      "access",
      "status",
      "last_error",
      "scan_interval_minutes",
      "next_scan_at",
      "last_scan_at",
      "connected_by_id",
      "created_at",
      "updated_at",
    ],
  };
}

/** Custom connectors of one workspace. */
export function customConnectorsSync(workspaceId: string): SyncSpec {
  return {
    table: "custom_connector",
    where: "workspace_id = $1",
    params: [workspaceId],
    columns: [
      "id",
      "workspace_id",
      "key",
      "name",
      "mcp_url",
      "audience",
      "added_by_id",
      "created_at",
    ],
  };
}

/**
 * Skills of one workspace, without `files`: a skill's extra files can reach 1 MB, so they load
 * on demand when someone opens the skill.
 */
export function skillsSync(workspaceId: string): SyncSpec {
  return {
    table: "skill",
    where: "workspace_id = $1",
    params: [workspaceId],
    columns: [
      "id",
      "workspace_id",
      "name",
      "description",
      "content",
      "source",
      "source_id",
      "enabled",
      "added_by_id",
      "created_at",
      "updated_at",
    ],
  };
}

/**
 * The copied memory sources of one workspace: its own and every company's, contact's and deal's
 * (ADR 0037). Source text stays in Supermemory and `synced_at` on the server.
 */
export function memorySourcesSync(workspaceId: string): SyncSpec {
  return {
    table: "memory_source",
    where: "workspace_id = $1",
    params: [workspaceId],
    columns: [
      "id",
      "workspace_id",
      "company_id",
      "contact_id",
      "deal_id",
      "kind",
      "title",
      "summary",
      "status",
      "created_at",
      "updated_at",
    ],
  };
}

/**
 * The copied memory facts of one workspace: its own and every company's, contact's and deal's
 * (ADR 0017, 0037). What ⌘K ranks and graphs draw; `synced_at` stays on the server.
 */
export function memoryFactsSync(workspaceId: string): SyncSpec {
  return {
    table: "memory_fact",
    where: "workspace_id = $1",
    params: [workspaceId],
    columns: [
      "id",
      "workspace_id",
      "source_id",
      "company_id",
      "contact_id",
      "deal_id",
      "text",
      "is_static",
      "is_latest",
      "is_forgotten",
      "version",
      "created_at",
      "updated_at",
    ],
  };
}

/**
 * The chats a user may see in one workspace: the ones they started (ADR 0048). Chats teammates
 * shared with them are never in it (ADR 0066): the chat page reads those one at a time, so the
 * shape stays served by its index. `session_id` stays on the server: only the agent proxy needs it.
 */
export function chatsSync(workspaceId: string, userId: string): SyncSpec {
  return {
    table: "chat",
    where: "workspace_id = $1 AND created_by_id = $2",
    params: [workspaceId, userId],
    columns: [
      "id",
      "workspace_id",
      "created_by_id",
      "title",
      "created_at",
      "updated_at",
      "last_message_at",
      "permission_mode",
      "record_kind",
      "record_id",
      "kind",
      "shared_at",
    ],
  };
}

/** One user's sidebar row (pins and folders) in one workspace. */
export function sidebarSync(workspaceId: string, userId: string): SyncSpec {
  return {
    table: "sidebar",
    where: "workspace_id = $1 AND user_id = $2",
    params: [workspaceId, userId],
  };
}

/** Custom field definitions of one workspace, archived ones included (settings restore them). */
export function fieldDefinitionsSync(workspaceId: string): SyncSpec {
  return { table: "field_definition", where: "workspace_id = $1", params: [workspaceId] };
}

/** The options of one workspace's select fields. */
export function fieldOptionsSync(workspaceId: string): SyncSpec {
  return { table: "field_option", where: "workspace_id = $1", params: [workspaceId] };
}

/** Custom field values of one workspace's companies, contacts and deals. */
export function fieldValuesSync(workspaceId: string): SyncSpec {
  return { table: "field_value", where: "workspace_id = $1", params: [workspaceId] };
}

/** The agent's proposed facts on the contacts of one workspace (ADR 0024). */
export function contactFactsSync(workspaceId: string): SyncSpec {
  return { table: "contact_fact", where: "workspace_id = $1", params: [workspaceId] };
}

/** The agent's briefs on the contacts of one workspace (ADR 0024). */
export function contactBriefsSync(workspaceId: string): SyncSpec {
  return { table: "contact_brief", where: "workspace_id = $1", params: [workspaceId] };
}

/**
 * One workspace's settings row: its reporting currency (ADR 0024). The tracking key is left to
 * the tracking screen.
 */
export function recordVisitsSync(
  workspace: string,
  kind: "company" | "contact",
  query: URLSearchParams,
): SyncSpec | null {
  const id = query.get("record");

  if (!id || !isRecordId(ID_PREFIXES[kind], id)) return null;

  return {
    table: "website_visit",
    where: `workspace_id = $1 AND ${kind}_id = $2`,
    params: [workspace, id],
    columns: ["id", "path", "referrer", "utm_source", "utm_medium", "utm_campaign", "occurred_at"],
  };
}

export function policyWorkingCopySync(workspace: string, query: URLSearchParams): SyncSpec | null {
  const policy = query.get("policy");
  const base = query.get("base");

  if (!policy || !isRecordId(ID_PREFIXES.policy, policy)) return null;

  if (!base || (base !== "new" && !isRecordId(ID_PREFIXES.policy_version, base))) return null;

  return {
    table: "policy_working_copy",
    where:
      "policy_id = $2 AND base = $3 AND policy_id IN (SELECT id FROM policy WHERE workspace_id = $1)",
    params: [workspace, policy, base],
    columns: ["policy_id", "base", "revision", "body"],
  };
}

export function workspaceSettingsSync(workspaceId: string): SyncSpec {
  return {
    table: "workspace_setting",
    where: "workspace_id = $1",
    params: [workspaceId],
    columns: [
      "workspace_id",
      "reporting_currency",
      "company_field_rules",
      "tracking_key",
      "usage_markup_bps",
      "updated_at",
    ],
  };
}

/**
 * One workspace's paid lookups (ADR 0027): what each cost the workspace, without what it cost us
 * or the provider's call id.
 */
export function usageSync(workspaceId: string): SyncSpec {
  return {
    table: "usage_event",
    where: "workspace_id = $1",
    params: [workspaceId],
    columns: [
      "id",
      "workspace_id",
      "user_id",
      "origin",
      "contract",
      "outcome",
      "price_micro",
      "record_kind",
      "record_id",
      "created_at",
    ],
  };
}

/**
 * What each of one workspace's lookups cost us: rows only when the caller is one of its owners or
 * admins (the subquery), so members never see our cost.
 */
export function usageCostsSync(workspaceId: string, userId: string): SyncSpec {
  return {
    table: "usage_event",
    where:
      'workspace_id = $1 AND workspace_id IN (SELECT "organizationId" FROM "member" WHERE "userId" = $2 AND role IN (\'owner\', \'admin\'))',
    params: [workspaceId, userId],
    columns: ["id", "workspace_id", "cost_micro"],
  };
}

/** Exchange rates: the fetched ones every workspace shares, plus one workspace's own. */
export function exchangeRatesSync(workspaceId: string): SyncSpec {
  return {
    table: "exchange_rate",
    where: "workspace_id IS NULL OR workspace_id = $1",
    params: [workspaceId],
  };
}

/** One workspace's shared views and one user's own. */
export function savedViewsSync(workspaceId: string, userId: string): SyncSpec {
  return {
    table: "saved_view",
    where: "workspace_id = $1 AND (shared = true OR owner_id = $2)",
    params: [workspaceId, userId],
  };
}
