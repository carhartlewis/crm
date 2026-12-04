/**
 * Record ids: a registered prefix, `_`, then 24 random base62 characters, such as
 * `com_0123456789ABCDEFGHIJKLMN`. The prefix says what an id is at a glance (in a URL, a log
 * or a support message). Ids are opaque, case-sensitive and immutable; they grant no access.
 * Client-safe: the browser makes ids for optimistic rows with the same function as the server.
 *
 * Rows created before prefixes keep their lowercase UUIDs, and those still validate
 * (`isRecordId`), so existing links and memory namespaces never move. better-auth's tables keep
 * their own ids. Same scheme as comp-neo (`packages/db/src/ids.ts` there).
 */

/**
 * One prefix per table that holds records, keyed by its contract root (or the table it will
 * be). Never reuse a prefix: a dropped table's prefix stays here, marked retired.
 */
export const ID_PREFIXES = {
  company: "com",
  contact: "ctc",
  deal: "del",
  activity: "act",
  field_definition: "fdf",
  field_option: "fop",
  field_value: "fvl",
  saved_view: "svw",
  exchange_rate: "fxr",
  contact_fact: "cft",
  website_visit: "wvs",
  // Reserved by ADR 0016 before the table existed; the workflows spec's `wfl` is not used.
  workflow: "wfk",
  workflow_version: "wfv",
  workflow_trigger: "wft",
  workflow_event: "wfe",
  workflow_run: "wfr",
  workflow_step_run: "wfs",
  workflow_step_item: "wfi",
  workflow_draft_checkpoint: "wfc",
  workflow_chat: "wch",
  connection: "cnx",
  custom_connector: "ccn",
  skill: "skl",
  chat: "cht",
  sidebar: "sbr",
  // Not a table: personal folders live in the `sidebar` row (ADR 0018), with ids of this scheme.
  folder: "fld",
  usage_event: "use",
  mailbox: "mbx",
  email_message: "eml",
  outbound_email: "out",
  email_never_log: "enl",
  // Compliance (spec 5.4).
  framework: "frm",
  requirement: "req",
  control: "ctl",
  evidence: "evd",
  evidence_proof: "prf",
  control_signal: "sgl",
  task: "tsk",
  person: "psn",
  person_check: "pck",
  policy: "pol",
  policy_comment: "pcm",
  policy_version: "plv",
  vendor: "vnd",
  vendor_document: "vdc",
  vendor_requirement: "vrq",
  risk: "rsk",
  risk_acceptance: "rac",
  hub_delivery: "hdl",
  // Vendor scans and findings (phase 2).
  vendor_scan: "vsc",
  vendor_finding: "vfd",
  // Pentest runs and findings (phase 3).
  pentest_run: "ptr",
  pentest_finding: "ptf",
  // Devices and the trust center (phase 4).
  device: "dev",
  trust_claim: "tcl",
  // Evidence captures and browser sign-ins (ADR 0058).
  evidence_capture: "cap",
  browser_signin: "bsn",
  desktop_capture_job: "dcj",
} as const;

/** Tables whose ids are not ours to make, and why. */
export const ID_EXEMPTIONS = {
  policy_working_copy: "one working copy per policy and base version",
  mailbox_cursor: "One history checkpoint per mailbox and workspace.",
  user: "managed by better-auth",
  session: "managed by better-auth",
  account: "managed by better-auth",
  verification: "managed by better-auth",
  workspace: "managed by better-auth (organization)",
  member: "managed by better-auth",
  invitation: "managed by better-auth",
  jwks: "managed by better-auth",
  oauthClient: "managed by better-auth",
  oauthResource: "managed by better-auth",
  oauthClientResource: "managed by better-auth",
  oauthRefreshToken: "managed by better-auth",
  oauthAccessToken: "managed by better-auth",
  oauthConsent: "managed by better-auth",
  oauthClientAssertion: "managed by better-auth",
  memory_fact: "a copy keyed by Supermemory's fact id (ADR 0017)",
  memory_source: "a copy keyed by owner id plus Supermemory's document id (ADR 0037)",
  deal_contact: "a join row keyed by (deal_id, contact_id)",
  workspace_setting: "one row per workspace, keyed by workspace_id",
  contact_brief: "one row per contact, keyed by contact_id",
  mailbox_message: "a join row keyed by (mailbox_id, gmail_message_id, workspace_id)",
  scf_release: "global catalog keyed by release and SCF id",
  scf_domain: "global catalog keyed by release and SCF id",
  scf_control: "global catalog keyed by release and SCF id",
  scf_control_alias: "global catalog keyed by release and SCF id",
  scf_assessment_objective: "global catalog keyed by release and SCF id",
  scf_evidence_request: "global catalog keyed by release and SCF id",
  scf_evidence_request_control: "global catalog keyed by release and SCF id",
  scf_risk: "global catalog keyed by release and SCF id",
  scf_control_risk: "global catalog keyed by release and SCF id",
  scf_threat: "global catalog keyed by release and SCF id",
  scf_control_threat: "global catalog keyed by release and SCF id",
  scf_framework: "global catalog keyed by release and SCF id",
  scf_requirement: "global catalog keyed by release and SCF id",
  scf_requirement_control: "global catalog keyed by release and SCF id",
  requirement_control: "a join row keyed by its two ids",
  evidence_control: "a join row keyed by its two ids",
  policy_control: "a join row keyed by its two ids",
  risk_control: "a join row keyed by its two ids",
  source_control_link: "one row per source and SCF control",
  hub_listener_state: "one row per workspace and listener",
  slack_member: "one row per linked Slack user",
  framework_score_day: "one row per framework and day",
  policy_drift: "one row per policy and fact",
  trust_center: "one row per workspace, keyed by workspace_id",
} as const;

export type IdPrefix = (typeof ID_PREFIXES)[keyof typeof ID_PREFIXES];

export const ID_BODY_LENGTH = 24;

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** The largest multiple of 62 below 256: bytes at or above it are dropped, so no bias. */
const UNBIASED_LIMIT = 256 - (256 % ALPHABET.length);

const BODY = new RegExp(`^[0-9A-Za-z]{${ID_BODY_LENGTH}}$`);

const LEGACY_UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;

/** 24 base62 characters from a cryptographically secure source, each equally likely. */
function randomBody(random: (bytes: Uint8Array) => Uint8Array) {
  let body = "";

  while (body.length < ID_BODY_LENGTH) {
    for (const byte of random(new Uint8Array(ID_BODY_LENGTH - body.length))) {
      if (byte < UNBIASED_LIMIT) body += ALPHABET.charAt(byte % ALPHABET.length);
    }
  }

  return body;
}

/** A new id, such as `com_0123456789ABCDEFGHIJKLMN`. `random` is injectable for tests. */
export function createId(
  prefix: IdPrefix,
  random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes),
) {
  return `${prefix}_${randomBody(random)}`;
}

/** Whether `value` is a prefixed id of this kind. */
export function isId(prefix: IdPrefix, value: string) {
  return value.startsWith(`${prefix}_`) && BODY.test(value.slice(prefix.length + 1));
}

/** A prefixed id of this kind, or a lowercase UUID from before prefixes. */
export function isRecordId(prefix: IdPrefix, value: string) {
  return isId(prefix, value) || LEGACY_UUID.test(value);
}
