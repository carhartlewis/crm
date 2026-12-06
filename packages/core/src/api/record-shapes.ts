/**
 * Electric shape proxy for companies (a raw route in apps/api, not part of `CompApi`). Call it
 * with `?workspace=<active workspace id>` plus Electric's protocol params; the workspace keeps
 * the URL, and so the browser cache entry, distinct per workspace.
 */
export const COMPANIES_SYNC_PATH = "/api/shapes/companies";

/** The active workspace's contacts (same `?workspace=` rule). */
export const CONTACTS_SYNC_PATH = "/api/shapes/contacts";

/** The active workspace's deals (same `?workspace=` rule). */
export const DEALS_SYNC_PATH = "/api/shapes/deals";

/** Who is on each deal in the active workspace (same `?workspace=` rule). */
export const DEAL_CONTACTS_SYNC_PATH = "/api/shapes/deal-contacts";

/** The active workspace's activity: notes, calls, emails, meetings, tasks, stage changes. */
export const ACTIVITIES_SYNC_PATH = "/api/shapes/activities";

/**
 * The active workspace's connections plus the caller's own personal ones (same `?workspace=`
 * rule). The proxy leaves out the sealed `credentials` column: tokens never leave the API.
 */
export const CONNECTIONS_SYNC_PATH = "/api/shapes/connections";

/** The active workspace's custom connectors (same `?workspace=` rule). */
export const CUSTOM_CONNECTORS_SYNC_PATH = "/api/shapes/custom-connectors";

/**
 * The active workspace's skills (same `?workspace=` rule), without each skill's extra files:
 * they can reach 1 MB per skill, so the skill sheet loads them on demand (`GET /api/skills/:id`).
 */
export const SKILLS_SYNC_PATH = "/api/shapes/skills";

/**
 * The active workspace's copied memory sources (same `?workspace=` rule): the workspace's own and
 * every company's, contact's and deal's, so graphs draw from local rows (ADR 0037). Source text
 * stays in Supermemory.
 */
export const MEMORY_SOURCES_SYNC_PATH = "/api/shapes/memory-sources";

/**
 * The active workspace's copied memory facts (same `?workspace=` rule): the workspace's own and
 * every company's, contact's and deal's, so ⌘K searches them and graphs draw them locally
 * (ADR 0017, 0037).
 */
export const MEMORY_FACTS_SYNC_PATH = "/api/shapes/memory-facts";

/**
 * The caller's own chats in the active workspace (same `?workspace=` rule): every chat is
 * private to the person who started it (ADR 0048). `session_id` stays on the server.
 */
export const CHATS_SYNC_PATH = "/api/shapes/chats";

/** The caller's own sidebar row in the active workspace (same `?workspace=` rule). */
export const SIDEBAR_SYNC_PATH = "/api/shapes/sidebar";

/** The active workspace's settings row: its reporting currency (same `?workspace=` rule). */
export const WORKSPACE_DIRECTORY_SYNC_PATH = "/api/shapes/workspace-directory";
export const DIRECTORY_MEMBERS_SYNC_PATH = "/api/shapes/directory-members";
export const DIRECTORY_USERS_SYNC_PATH = "/api/shapes/directory-users";
export const MAILBOX_STATUS_SYNC_PATH = "/api/shapes/mailbox-status";
export const DRAFT_STATUS_SYNC_PATH = "/api/shapes/draft-status";
export const COMPANY_VISITS_SYNC_PATH = "/api/shapes/company-visits";
export const CONTACT_VISITS_SYNC_PATH = "/api/shapes/contact-visits";
export const WORKSPACE_SETTINGS_SYNC_PATH = "/api/shapes/workspace-settings";

/** Exchange rates: the fetched ones every workspace shares, plus the active workspace's own. */
export const EXCHANGE_RATES_SYNC_PATH = "/api/shapes/exchange-rates";

/** The active workspace's shared views and the caller's own (same `?workspace=` rule). */
export const SAVED_VIEWS_SYNC_PATH = "/api/shapes/saved-views";

/** The active workspace's custom field definitions (same `?workspace=` rule). */
export const FIELD_DEFINITIONS_SYNC_PATH = "/api/shapes/field-definitions";

/** The options of the active workspace's select fields (same `?workspace=` rule). */
export const FIELD_OPTIONS_SYNC_PATH = "/api/shapes/field-options";

/** The active workspace's custom field values (same `?workspace=` rule). */
export const FIELD_VALUES_SYNC_PATH = "/api/shapes/field-values";

/**
 * The agent proxy's prefix: `useEveAgent({ baseUrl: chatAgentBase(chatId) })`. The API checks
 * the chat and forwards `/eve/v1/session/<its session>/…` to the agent (ADR 0018).
 */
export const chatAgentBase = (chatId: string) => `/api/chats/${encodeURIComponent(chatId)}/agent`;

/** The agent's proposed facts on the active workspace's contacts (same `?workspace=` rule). */
export const CONTACT_FACTS_SYNC_PATH = "/api/shapes/contact-facts";

/**
 * The active workspace's paid lookups (ADR 0027): what each cost the workspace, for the Usage
 * page and a record's spend. Same `?workspace=` rule; what they cost us is a separate shape.
 */
export const USAGE_SYNC_PATH = "/api/shapes/usage";

/** What each of the workspace's lookups cost us; rows only for the workspace's owners and admins. */
export const USAGE_COSTS_SYNC_PATH = "/api/shapes/usage-costs";

/** The agent's briefs on the active workspace's contacts (same `?workspace=` rule). */
export const CONTACT_BRIEFS_SYNC_PATH = "/api/shapes/contact-briefs";

/** The active workspace's workflows, without the draft (it holds step code; ADR 0038). */
export const WORKFLOWS_SYNC_PATH = "/api/shapes/workflows";

/** The triggers of the active workspace's workflows. */
export const WORKFLOW_TRIGGERS_SYNC_PATH = "/api/shapes/workflow-triggers";

/** The active workspace's workflow runs, without their input. */
export const WORKFLOW_RUNS_SYNC_PATH = "/api/shapes/workflow-runs";

/** The steps of those runs, without outputs, logs and wait state. */
export const WORKFLOW_STEP_RUNS_SYNC_PATH = "/api/shapes/workflow-step-runs";

/** The batches of `each` steps, without their records and outputs. */
export const WORKFLOW_STEP_ITEMS_SYNC_PATH = "/api/shapes/workflow-step-items";

/** The versions of the active workspace's workflows, without their definitions (ADR 0042). */
export const WORKFLOW_VERSIONS_SYNC_PATH = "/api/shapes/workflow-versions";

/**
 * Every step of one run with its output, log and wait state (ADR 0042): `?workspace=` as above,
 * plus `?run=<workflow run id>`. A malformed run id is refused with 400.
 */
export const WORKFLOW_RUN_STEPS_SYNC_PATH = "/api/shapes/workflow-run-steps";

/** Every batch of one run's `each` steps with its records and output; `?run=` as above. */
export const WORKFLOW_RUN_ITEMS_SYNC_PATH = "/api/shapes/workflow-run-items";

/** The base URL of a workflow's chat with the `workflows` agent, for `useEveAgent`. */
export const workflowAgentBase = (workflowId: string) =>
  `/api/workflows/${encodeURIComponent(workflowId)}/agent`;
