import {
  CONTROL_SIGNALS_SYNC_PATH,
  CONTROLS_SYNC_PATH,
  BROWSER_SIGNINS_SYNC_PATH,
  DEVICES_SYNC_PATH,
  EVIDENCE_CONTROLS_SYNC_PATH,
  EVIDENCE_PROOFS_SYNC_PATH,
  EVIDENCE_SYNC_PATH,
  FRAMEWORK_SCORE_DAYS_SYNC_PATH,
  FRAMEWORKS_SYNC_PATH,
  PEOPLE_SYNC_PATH,
  PERSON_CHECKS_SYNC_PATH,
  POLICIES_SYNC_PATH,
  POLICY_CONTROLS_SYNC_PATH,
  POLICY_COMMENTS_SYNC_PATH,
  POLICY_VERSIONS_SYNC_PATH,
  REQUIREMENT_CONTROLS_SYNC_PATH,
  REQUIREMENTS_SYNC_PATH,
  RISK_ACCEPTANCES_SYNC_PATH,
  RISK_CONTROLS_SYNC_PATH,
  RISKS_SYNC_PATH,
  SOURCE_CONTROL_LINKS_SYNC_PATH,
  TASKS_SYNC_PATH,
  TRUST_CLAIMS_SYNC_PATH,
  VENDOR_DOCUMENTS_SYNC_PATH,
  VENDOR_FINDINGS_SYNC_PATH,
  PENTEST_FINDINGS_SYNC_PATH,
  PENTEST_RUNS_SYNC_PATH,
  VENDOR_REQUIREMENTS_SYNC_PATH,
  VENDOR_SCANS_SYNC_PATH,
  VENDORS_SYNC_PATH,
} from "@comp/core/api";
import { ID_PREFIXES, isRecordId } from "@comp/core/ids";

/**
 * Electric shape proxy: pure URL and header rules. The route (routes.ts) authenticates the
 * session and picks the workspace; these functions decide exactly what reaches Electric and what
 * comes back to the browser.
 */

/**
 * Electric protocol params a client may send, from `ELECTRIC_PROTOCOL_QUERY_PARAMS` in
 * `@electric-sql/client` 1.5.x. Everything else (`table`, `where`, `params[*]`, `columns`,
 * `replica`, `secret`, `workspace`) is dropped or set by the server. The `subset__*` params
 * only narrow a snapshot inside the server-fixed shape; they cannot widen it.
 */
export const ELECTRIC_PROTOCOL_PARAMS: ReadonlySet<string> = new Set([
  "live",
  "live_sse",
  "experimental_live_sse",
  "handle",
  "offset",
  "cursor",
  "expired_handle",
  "log",
  "subset__where",
  "subset__limit",
  "subset__offset",
  "subset__order_by",
  "subset__params",
  "subset__where_expr",
  "subset__order_by_expr",
  "cache-buster",
]);

/** A shape the server defines: one table and a parameterised row filter. */
export interface SyncSpec {
  table: string;
  where: string;
  /** Positional values for `$1`, `$2`, … in `where`. */
  params: readonly string[];
  /** The columns that reach the browser (primary key included); all of them when absent. */
  columns?: readonly string[];
}

/** The `/v1/shape` URL for `spec`, carrying only the client's protocol params. */
export function electricUrlFor(
  electric: URL,
  secret: string,
  client: URLSearchParams,
  spec: SyncSpec,
) {
  const url = new URL("/v1/shape", electric);

  for (const [key, value] of client) {
    if (ELECTRIC_PROTOCOL_PARAMS.has(key)) url.searchParams.append(key, value);
  }

  url.searchParams.set("table", spec.table);
  url.searchParams.set("where", spec.where);

  if (spec.columns) url.searchParams.set("columns", spec.columns.join(","));

  for (const [index, value] of spec.params.entries()) {
    url.searchParams.set(`params[${index + 1}]`, value);
  }

  url.searchParams.set("secret", secret);

  return url;
}

/** Request headers forwarded to Electric: only the conditional-request validator. */
export function electricRequestHeaders(incoming: Headers) {
  const headers = new Headers();
  const etag = incoming.get("if-none-match");

  if (etag) headers.set("if-none-match", etag);

  return headers;
}

/**
 * Shape data is per user, so a shared cache must never store it: `public` becomes `private` and
 * `s-maxage` (shared caches only) is dropped. The browser keeps Electric's freshness rules.
 */
export function privateCacheControl(value: string | null) {
  const directives = (value ?? "")
    .split(",")
    .map((directive) => directive.trim())
    .filter((directive) => {
      const name = directive.split("=")[0]?.toLowerCase() ?? "";

      return name !== "" && name !== "public" && name !== "private" && name !== "s-maxage";
    });

  return directives.length > 0 ? ["private", ...directives].join(", ") : "private, no-store";
}

const KEPT_HEADERS = new Set(["content-type", "etag", "retry-after"]);

/**
 * Response headers for the browser. Keeps Electric's `electric-*` headers, the content type, the
 * ETag and `retry-after`. Drops hop-by-hop and encoding headers (fetch already decoded the body,
 * so `content-encoding`/`content-length` would be wrong), and Electric's own CORS and `vary`.
 */
export function proxyResponseHeaders(upstream: Headers) {
  const headers = new Headers();

  for (const [key, value] of upstream) {
    if (key.startsWith("electric-") || KEPT_HEADERS.has(key)) headers.set(key, value);
  }

  headers.set("cache-control", privateCacheControl(upstream.get("cache-control")));
  headers.set("vary", "Cookie");

  return headers;
}

/** The browser response: Electric's status and streamed body with the proxied headers. */
export function proxyResponse(upstream: Response) {
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: proxyResponseHeaders(upstream.headers),
  });
}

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
 * The chats a user may see in one workspace: the ones they started (ADR 0048). `session_id` stays
 * on the server: only the agent proxy needs it.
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

/**
 * One workspace's workflows (ADR 0038), without `draft_definition`: the draft holds step code. The
 * editor draws `draft_graph` instead, the draft without code, with its problems, whether it differs
 * from the active version and its revision (ADR 0042). A step's code loads through the API.
 */
export function workflowsSync(workspaceId: string): SyncSpec {
  return {
    table: "workflow",
    where: "workspace_id = $1",
    params: [workspaceId],
    columns: [
      "id",
      "workspace_id",
      "owner_kind",
      "preset_key",
      "preset_version",
      "customized_at",
      "name",
      "description",
      "status",
      "draft_graph",
      "draft_problems",
      "draft_differs",
      "draft_revision",
      "active_version_id",
      "concurrency",
      "consecutive_failures",
      "suspended_reason",
      "created_by",
      "created_at",
      "updated_at",
    ],
  };
}

/**
 * The published versions of one workspace's workflows (ADR 0042), without `definition`: it holds
 * step code. Preview versions are in the shape too (`source = 'preview'`); the versions list
 * leaves them out. A version's graph loads through the API.
 */
export function workflowVersionsSync(workspaceId: string): SyncSpec {
  return {
    table: "workflow_version",
    where: "workspace_id = $1",
    params: [workspaceId],
    columns: [
      "id",
      "workspace_id",
      "workflow_id",
      "revision",
      "source",
      "published_by",
      "note",
      "created_at",
    ],
  };
}

/** The triggers of one workspace's workflows: the list's "starts when" and "next run". */
export function workflowTriggersSync(workspaceId: string): SyncSpec {
  return { table: "workflow_trigger", where: "workspace_id = $1", params: [workspaceId] };
}

/**
 * One workspace's workflow runs, without `input`: a manual run's input and an event run's event
 * load with the run's details.
 */
export function workflowRunsSync(workspaceId: string): SyncSpec {
  return {
    table: "workflow_run",
    where: "workspace_id = $1",
    params: [workspaceId],
    columns: [
      "id",
      "workspace_id",
      "workflow_id",
      "version_id",
      "trigger_type",
      "event_id",
      "trigger_id",
      "scheduled_slot",
      "request_key",
      "dedupe_key",
      "subject_kind",
      "subject_id",
      "status",
      "skipped_reason",
      "error",
      "started_by",
      "acts_as",
      "created_at",
      "started_at",
      "finished_at",
    ],
  };
}

/**
 * The steps of one workspace's runs, without `output`, `resume_state` and `log`: they can be
 * large, and the step detail reads them through the API when it opens.
 */
export function workflowStepRunsSync(workspaceId: string): SyncSpec {
  return {
    table: "workflow_step_run",
    where: "workspace_id = $1",
    params: [workspaceId],
    columns: [
      "id",
      "workspace_id",
      "run_id",
      "node_key",
      "node_name",
      "status",
      "error",
      "would_do",
      "attempt",
      "resume_at",
      "eve_session_id",
      "lease_until",
      "created_at",
      "started_at",
      "finished_at",
    ],
  };
}

/**
 * The batches of one workspace's `each` steps, without `items` and `output`: the status of each
 * batch is enough for "Filled 120 of 480"; the records and answers load with the run.
 */
export function workflowStepItemsSync(workspaceId: string): SyncSpec {
  return {
    table: "workflow_step_item",
    where: "workspace_id = $1",
    params: [workspaceId],
    columns: [
      "id",
      "workspace_id",
      "run_id",
      "node_key",
      "index",
      "status",
      "error",
      "attempt",
      "eve_session_id",
      "lease_until",
      "created_at",
      "started_at",
      "finished_at",
    ],
  };
}

/**
 * The run a one-run shape is about, from `?run=`: a workflow run id, or null. The shape's row
 * filter also binds the workspace, so a run of another workspace has no rows.
 */
export function runIdOf(query: URLSearchParams): string | null {
  const run = query.get("run");

  return run !== null && isRecordId(ID_PREFIXES.workflow_run, run) ? run : null;
}

/**
 * Every step of one run, with `output`, `log` and `resume_state` (ADR 0042): what the run detail
 * shows, live while the run goes on. Opened while someone looks at the run, so the workspace-wide
 * step shape can stay small.
 */
export function workflowRunStepsSync(workspaceId: string, runId: string): SyncSpec {
  return {
    table: "workflow_step_run",
    where: "workspace_id = $1 AND run_id = $2",
    params: [workspaceId, runId],
    columns: [
      "id",
      "workspace_id",
      "run_id",
      "node_key",
      "node_name",
      "status",
      "output",
      "error",
      "would_do",
      "log",
      "attempt",
      "resume_at",
      "resume_state",
      "eve_session_id",
      "lease_until",
      "created_at",
      "started_at",
      "finished_at",
    ],
  };
}

/** Every batch of one run's `each` steps, with its records (`items`) and `output` (ADR 0042). */
export function workflowRunItemsSync(workspaceId: string, runId: string): SyncSpec {
  return {
    table: "workflow_step_item",
    where: "workspace_id = $1 AND run_id = $2",
    params: [workspaceId, runId],
    columns: [
      "id",
      "workspace_id",
      "run_id",
      "node_key",
      "index",
      "items",
      "status",
      "output",
      "error",
      "attempt",
      "eve_session_id",
      "lease_until",
      "created_at",
      "started_at",
      "finished_at",
    ],
  };
}

/** A synced compliance table: one workspace's rows (spec 5.5). */
export interface SyncedTable {
  /** The proxy path, a `*_SYNC_PATH` of `@comp/core/api`. */
  readonly path: `/api/shapes/${string}`;
  readonly table: string;
  /** The columns that reach the browser; every column when absent. */
  readonly columns?: readonly string[];
}

/**
 * The synced compliance tables, by proxy path. Each is one workspace's rows of one table. Where a table
 * holds long text, files or the hub's working data, the column list leaves it out, so it never
 * reaches a browser: requirement `text`, control `description` and `question`, evidence
 * `description`, proof `details` and `file_key`, signal `proof_details`, check `details` and
 * `file_key`, version `body`, report `file_key`, `sha256` and `extracted`, finding `details`
 * (the Prowler result), pentest run `sandbox_id` and `report_file_key`, pentest finding
 * `reproduction` and `details`, and device `token_hash`, `previous_token_hash` and
 * `check_details`. `connection` syncs through `connectionsSync`. The catalog (`scf_*`),
 * `hub_delivery`, `hub_listener_state`, `policy_drift`, `trust_center` and `workflow_event`
 * never sync.
 */
export const COMPLIANCE_SYNCED: readonly SyncedTable[] = [
  { path: FRAMEWORKS_SYNC_PATH, table: "framework" },
  {
    path: REQUIREMENTS_SYNC_PATH,
    table: "requirement",
    columns: [
      "id",
      "workspace_id",
      "framework_id",
      "catalog_id",
      "code",
      "name",
      "parent_code",
      "sort",
      "mapped",
      "scored",
    ],
  },
  { path: REQUIREMENT_CONTROLS_SYNC_PATH, table: "requirement_control" },
  {
    path: CONTROLS_SYNC_PATH,
    table: "control",
    columns: [
      "id",
      "workspace_id",
      "release_id",
      "scf_id",
      "domain_code",
      "name",
      "weight",
      "cadence",
      "status",
      "not_applicable_reason",
      "owner_user_id",
      "notes",
      "in_scope",
      "state",
      "evidence_status",
      "evidence_due_at",
      "open_signals",
      "blocking_signals",
      "accepted_until",
      "state_changed_at",
      "created_at",
      "updated_at",
    ],
  },
  {
    path: EVIDENCE_SYNC_PATH,
    table: "evidence",
    columns: [
      "id",
      "workspace_id",
      "code",
      "name",
      "frequency",
      "owner_user_id",
      "automation_paused_at",
      "not_applicable_reason",
      "status",
      "valid_until",
      "created_at",
      "updated_at",
    ],
  },
  { path: EVIDENCE_CONTROLS_SYNC_PATH, table: "evidence_control" },
  {
    path: EVIDENCE_PROOFS_SYNC_PATH,
    table: "evidence_proof",
    columns: [
      "id",
      "workspace_id",
      "evidence_id",
      "origin_kind",
      "origin_key",
      "source_kind",
      "source_id",
      "summary",
      "collected_at",
      "valid_until",
      "revoked_at",
      "revoked_reason",
      "created_by_id",
      "created_at",
      // A browser capture (ADR 0058); the capture itself loads through the API.
      "capture_id",
    ],
  },
  {
    path: CONTROL_SIGNALS_SYNC_PATH,
    table: "control_signal",
    columns: [
      "id",
      "workspace_id",
      "scf_control_id",
      "source_kind",
      "source_id",
      "linked_by",
      "link_confidence",
      "outcome",
      "severity",
      "fix_by",
      "risk_acceptance_id",
      "proof_summary",
      "source_version",
      "observed_at",
      "updated_at",
    ],
  },
  { path: TASKS_SYNC_PATH, table: "task" },
  { path: PEOPLE_SYNC_PATH, table: "person" },
  {
    path: PERSON_CHECKS_SYNC_PATH,
    table: "person_check",
    columns: [
      "id",
      "workspace_id",
      "person_id",
      "kind",
      "subject_id",
      "status",
      "decided_at",
      "valid_until",
      "decided_by_id",
      "created_at",
      "updated_at",
    ],
  },
  { path: POLICY_COMMENTS_SYNC_PATH, table: "policy_comment" },
  { path: POLICIES_SYNC_PATH, table: "policy" },
  {
    path: POLICY_VERSIONS_SYNC_PATH,
    table: "policy_version",
    columns: [
      "id",
      "workspace_id",
      "policy_id",
      "revision",
      "source",
      "drift_fact",
      "facts",
      "status",
      "approved_by_id",
      "published_at",
      "created_by_id",
      "created_at",
    ],
  },
  { path: POLICY_CONTROLS_SYNC_PATH, table: "policy_control" },
  { path: VENDORS_SYNC_PATH, table: "vendor" },
  {
    path: VENDOR_DOCUMENTS_SYNC_PATH,
    table: "vendor_document",
    columns: [
      "id",
      "workspace_id",
      "vendor_id",
      "kind",
      "period_start",
      "period_end",
      "valid_until",
      "opinion",
      "exception_count",
      "status",
      "scope_covers_service",
      "analyzed_at",
      "created_by_id",
      "created_at",
    ],
  },
  { path: VENDOR_REQUIREMENTS_SYNC_PATH, table: "vendor_requirement" },
  { path: SOURCE_CONTROL_LINKS_SYNC_PATH, table: "source_control_link" },
  { path: VENDOR_SCANS_SYNC_PATH, table: "vendor_scan" },
  {
    path: VENDOR_FINDINGS_SYNC_PATH,
    table: "vendor_finding",
    columns: [
      "id",
      "workspace_id",
      "vendor_id",
      "connection_id",
      "fingerprint",
      "provider",
      "account_key",
      "region",
      "check_id",
      "check_title",
      "service",
      "resource_id",
      "resource_kind",
      "severity",
      "status",
      "resolved_by",
      "suppressed",
      "suppression_reason",
      "verified_absent",
      "verified_at",
      "verified_scan_id",
      "fix_applied_at",
      "first_found_at",
      "last_seen_at",
      "last_scan_id",
      "risk_id",
      "created_at",
      "updated_at",
    ],
  },
  {
    path: PENTEST_RUNS_SYNC_PATH,
    table: "pentest_run",
    columns: [
      "id",
      "workspace_id",
      "target",
      "trigger",
      "retest_of_finding_id",
      "status",
      "requested_by_id",
      "current_step",
      "critical",
      "high",
      "medium",
      "low",
      "info",
      "leased_until",
      "cancel_requested_at",
      "error_code",
      "error",
      "created_at",
      "started_at",
      "finished_at",
      "updated_at",
    ],
  },
  {
    path: PENTEST_FINDINGS_SYNC_PATH,
    table: "pentest_finding",
    columns: [
      "id",
      "workspace_id",
      "target",
      "fingerprint",
      "first_run_id",
      "last_run_id",
      "title",
      "severity",
      "status",
      "resolved_by",
      "resolved_by_run_id",
      "resolved_at",
      "cvss",
      "cwe",
      "endpoint",
      "method",
      "summary",
      "impact",
      "remediation",
      "risk_id",
      "first_seen_at",
      "last_seen_at",
      "created_at",
      "updated_at",
    ],
  },
  {
    path: DEVICES_SYNC_PATH,
    table: "device",
    columns: [
      "id",
      "workspace_id",
      "person_id",
      "device_key",
      "name",
      "hostname",
      "platform",
      "os_version",
      "hardware_model",
      "serial_number",
      "agent_version",
      "status",
      "checks",
      "last_run_id",
      "last_check_in_at",
      "token_issued_at",
      "previous_token_expires_at",
      "removed_at",
      "removed_by_id",
      "created_at",
      "updated_at",
    ],
  },
  { path: TRUST_CLAIMS_SYNC_PATH, table: "trust_claim" },
  {
    path: BROWSER_SIGNINS_SYNC_PATH,
    table: "browser_signin",
    columns: [
      "id",
      "workspace_id",
      "owner_user_id",
      "label",
      "sites",
      "signin_url",
      "account",
      "status",
      "runner",
      "lost_at",
      "last_used_at",
      "created_at",
      "updated_at",
    ],
  },
  { path: RISKS_SYNC_PATH, table: "risk" },
  { path: RISK_CONTROLS_SYNC_PATH, table: "risk_control" },
  { path: RISK_ACCEPTANCES_SYNC_PATH, table: "risk_acceptance" },
  { path: FRAMEWORK_SCORE_DAYS_SYNC_PATH, table: "framework_score_day" },
];

/** A compliance shape for one workspace. The workspace id is bound as a parameter. */
export function complianceSync(entry: SyncedTable, workspaceId: string): SyncSpec {
  const spec: SyncSpec = { table: entry.table, where: "workspace_id = $1", params: [workspaceId] };

  if (entry.columns) spec.columns = entry.columns;

  return spec;
}
