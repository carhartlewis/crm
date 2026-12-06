import { Context, Schema } from "effect";
import { StoredFolders, StoredPinned, StoredRecent } from "../chat/index.ts";
import {
  BROWSER_SIGNIN_RUNNERS,
  BROWSER_SIGNIN_STATUSES,
  BrowserCookies,
  PageReading,
} from "../evidence-capture/index.ts";
import {
  ConnectionStatus,
  ControlStatus,
  DEVICE_REPORTABLE_CHECK_KINDS,
  DeviceAgentReason,
  DeviceCheckKind,
  DeviceCheckResult,
  DeviceChecks,
  DeviceCheckStatus,
  DevicePlatform,
  DeviceReportableCheckKind,
  Employment,
  FindingResolvedBy,
  FindingStatus,
  LinkedBy,
  LinkSourceKind,
  PentestErrorCode,
  PentestFindingMemberStatus,
  PentestFindingStatus,
  PentestResolvedBy,
  PentestRunStatus,
  PentestRunTrigger,
  PersonCheckKind,
  PersonCheckStatus,
  PersonStatus,
  PolicyFact,
  PolicyFacts,
  PolicyVersionSource,
  PROOF_SUMMARY_MAX,
  ReviewFrequency,
  RiskStatus,
  RiskTreatment,
  ScanCoverage,
  ScanErrorCode,
  ScanStatus,
  ScanTrigger,
  ScopeCoversService,
  ScoreLevel,
  ScoreUnit,
  Severity,
  Soc2Profile,
  TaskPriority,
  TaskStatus,
  TrustCenterStatus,
  TrustClaimReason,
  VendorCriticality,
  VendorDocumentKind,
  VendorRequirementStatus,
  VendorStatus,
} from "../compliance/index.ts";
import { WebsiteActivity } from "../tracking/index.ts";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
} from "effect/http-api";

/**
 * Shared API contract. Client-safe: schemas and endpoint definitions only. The
 * server implementation lives in `apps/api`; `apps/web` derives a typed client.
 */

export class SessionUser extends Schema.Class<SessionUser>("SessionUser")({
  id: Schema.String,
  name: Schema.String,
  email: Schema.String,
  emailVerified: Schema.Boolean,
  image: Schema.NullOr(Schema.String),
}) {}

export class CurrentUser extends Context.Service<CurrentUser, SessionUser>()(
  "@comp/core/api/CurrentUser",
) {}

/**
 * The session's active workspace (better-auth `activeOrganizationId`), as stored on the session.
 * Not yet checked against membership: workspace-scoped handlers verify it before use.
 */
export class CurrentSession extends Context.Service<
  CurrentSession,
  { readonly activeWorkspaceId: string | null }
>()("@comp/core/api/CurrentSession") {}

export class Unauthorized extends Schema.TaggedError<Unauthorized>()(
  "Unauthorized",
  { message: Schema.String },
  { httpApiStatus: 401 },
) {}

/** Resolves the better-auth session cookie into `CurrentUser` and `CurrentSession`, or fails with 401. */
export class Authentication extends HttpApiMiddleware.Service<
  Authentication,
  { provides: CurrentUser | CurrentSession; requires: never }
>()("@comp/core/api/Authentication", { error: Unauthorized }) {}

export class SystemApi extends HttpApiGroup.make("system", { topLevel: true }).add(
  HttpApiEndpoint.get("health", "/health", { success: HttpApiSchema.NoContent }),
) {}

/** The id is not in the caller's active workspace (or does not exist). */
export class NotFound extends Schema.TaggedError<NotFound>()(
  "NotFound",
  { message: Schema.String },
  { httpApiStatus: 404 },
) {}

/** The session has no active workspace, or the user is not a member of it. */
export class NoActiveWorkspace extends Schema.TaggedError<NoActiveWorkspace>()(
  "NoActiveWorkspace",
  { message: Schema.String },
  { httpApiStatus: 403 },
) {}

/** Input that fails the shared rules (`@comp/core/company`); `message` is shown to the user. */
export class Invalid extends Schema.TaggedError<Invalid>()(
  "Invalid",
  { message: Schema.String },
  { httpApiStatus: 400 },
) {}

/** A picture a user chose, already cropped to a square in the browser, as base64. */
export const AvatarUpload = Schema.Struct({
  image: Schema.String.check(Schema.isMaxLength(1_500_000)),
});

export class AccountApi extends HttpApiGroup.make("account")
  .add(HttpApiEndpoint.get("me", "/me", { success: SessionUser }))
  /** Stores the picture and returns its URL; the client then saves it as the user's image. */
  .add(
    HttpApiEndpoint.post("avatar", "/avatar", {
      payload: AvatarUpload,
      success: Schema.Struct({ url: Schema.String }),
      error: [Invalid],
    }),
  )
  .middleware(Authentication)
  .prefix("/account") {}

/**
 * A `company` row exactly as the Electric shape sends it: snake_case table columns, timestamps
 * as Postgres text (`2026-11-26 22:06:00.123+00`).
 */
export const Company = Schema.Struct({
  id: Schema.String,
  workspace_id: Schema.String,
  name: Schema.String,
  domain: Schema.NullOr(Schema.String),
  owner_id: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String,
});

export type Company = typeof Company.Type;

/** The Postgres transaction id of a write. The client awaits it in the shape before dropping optimistic state. */
export const TxId = Schema.Struct({ txid: Schema.Number });

const Text = Schema.NullOr(Schema.String);
const Patchable = Schema.optional(Text);

/**
 * A PATCH body: any of a kind's editable columns (`COMPANY_FIELDS` and friends in
 * `@comp/core/records`), each a string or null. The API normalises and checks every value.
 */
const patchOf = <const Columns extends readonly string[]>(columns: Columns) =>
  // SAFETY: `fromEntries` gets exactly one `Patchable` entry per column in `columns`.
  Object.fromEntries(columns.map((column) => [column, Patchable])) as {
    readonly [K in Columns[number]]: typeof Patchable;
  };

export const CreateCompany = Schema.Struct({
  /** Made in the browser: `createId("com")` from `@comp/core/ids` (or a UUID from before prefixes). */
  id: Schema.String,
  name: Schema.String,
  domain: Text,
  owner_id: Schema.optional(Text),
});

export const UpdateCompany = Schema.Struct({
  ...patchOf([
    "name",
    "domain",
    "website",
    "phone",
    "email",
    "industry",
    "city",
    "country",
    "employee_count",
    "founded_year",
    "owner_id",
    "description",
    "linkedin_url",
    "twitter_url",
    "github_url",
    "primary_contact_id",
  ]),
  /** True archives the company (hidden from lists), false restores it. */
  archived: Schema.optional(Schema.Boolean),
});

const RecordErrors = [NotFound, NoActiveWorkspace, Invalid];

/** Create, patch and delete for one record kind: `POST /`, `PATCH /:id`, `DELETE /:id`. */
const recordEndpoints = <C extends Schema.Top, U extends Schema.Top>(create: C, update: U) =>
  [
    HttpApiEndpoint.post("create", "/", { payload: create, success: TxId, error: RecordErrors }),
    HttpApiEndpoint.patch("update", "/:id", {
      params: { id: Schema.String },
      payload: update,
      success: TxId,
      error: RecordErrors,
    }),
    HttpApiEndpoint.delete("remove", "/:id", {
      params: { id: Schema.String },
      success: TxId,
      error: RecordErrors,
    }),
  ] as const;

export class CompaniesApi extends HttpApiGroup.make("companies")
  .add(...recordEndpoints(CreateCompany, UpdateCompany))
  .add(
    /**
     * Re-enrich: copies the company's logo again and refreshes its website research, off the
     * request path. `queued` is false when the company has no domain to look up.
     */
    HttpApiEndpoint.post("enrich", "/:id/enrich", {
      params: { id: Schema.String },
      success: Schema.Struct({ queued: Schema.Boolean }),
      error: RecordErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/companies") {}

export const CreateContact = Schema.Struct({
  /** `createId("ctc")`. */
  id: Schema.String,
  first_name: Schema.String,
  last_name: Schema.optional(Text),
  email: Schema.optional(Text),
  phone: Schema.optional(Text),
  title: Schema.optional(Text),
  linkedin_url: Schema.optional(Text),
  company_id: Schema.optional(Text),
  owner_id: Schema.optional(Text),
  /** How the row arrived (`RECORD_SOURCES`); `manual` when left out, `search` from a people search. */
  source: Schema.optional(Schema.String),
});

export const UpdateContact = Schema.Struct({
  ...patchOf([
    "first_name",
    "last_name",
    "title",
    "email",
    "phone",
    "linkedin_url",
    "twitter_url",
    "github_url",
    "seniority",
    "function",
    "company_id",
    "owner_id",
  ]),
  archived: Schema.optional(Schema.Boolean),
});

export class ContactsApi extends HttpApiGroup.make("contacts")
  .add(...recordEndpoints(CreateContact, UpdateContact))
  .middleware(Authentication)
  .prefix("/contacts") {}

export const CreateDeal = Schema.Struct({
  /** `createId("del")`. */
  id: Schema.String,
  name: Schema.String,
  company_id: Schema.String,
  owner_id: Schema.optional(Text),
  stage: Schema.optional(Schema.String),
  amount: Schema.optional(Text),
  currency: Schema.optional(Schema.String),
  expected_close_date: Schema.optional(Text),
});

export const UpdateDeal = Schema.Struct({
  ...patchOf([
    "name",
    "amount",
    "currency",
    "expected_close_date",
    "company_id",
    "owner_id",
    "description",
  ]),
  /** A new stage; the API stamps when it changed and logs a stage change. */
  stage: Schema.optional(Schema.String),
  /** Why a lost or unqualified deal closed; required when moving to one of those stages. */
  closed_reason: Patchable,
  archived: Schema.optional(Schema.Boolean),
});

export class DealsApi extends HttpApiGroup.make("deals")
  .add(...recordEndpoints(CreateDeal, UpdateDeal))
  .add(
    /** Puts a contact on a deal, or changes their role when already on it. */
    HttpApiEndpoint.put("attachContact", "/:id/contacts/:contactId", {
      params: { id: Schema.String, contactId: Schema.String },
      payload: Schema.Struct({ role: Schema.optional(Text) }),
      success: TxId,
      error: RecordErrors,
    }),
    HttpApiEndpoint.delete("detachContact", "/:id/contacts/:contactId", {
      params: { id: Schema.String, contactId: Schema.String },
      success: TxId,
      error: RecordErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/deals") {}

export const CreateActivity = Schema.Struct({
  /** `createId("act")`. */
  id: Schema.String,
  /** One of `LOGGED_ACTIVITY_TYPES`: note, call, email, meeting or task. */
  type: Schema.String,
  subject: Schema.optional(Text),
  body: Schema.optional(Text),
  /** ISO timestamp; now when left out. */
  occurred_at: Schema.optional(Schema.String),
  due_at: Schema.optional(Text),
  company_id: Schema.optional(Text),
  contact_id: Schema.optional(Text),
  deal_id: Schema.optional(Text),
});

export const UpdateActivity = Schema.Struct({
  subject: Patchable,
  body: Patchable,
  due_at: Patchable,
  /** Tasks: true marks it done now, false reopens it. */
  completed: Schema.optional(Schema.Boolean),
});

export class ActivitiesApi extends HttpApiGroup.make("activities")
  .add(...recordEndpoints(CreateActivity, UpdateActivity))
  .middleware(Authentication)
  .prefix("/activities") {}

/** A third-party server failed; `message` is shown to the user. */
export class UpstreamUnavailable extends Schema.TaggedError<UpstreamUnavailable>()(
  "UpstreamUnavailable",
  { message: Schema.String },
  { httpApiStatus: 502 },
) {}

/** Read: the app's read-only tools. Write: all of them. See `@comp/integrations`. */
export const ConnectionAccess = Schema.Literals(["read", "write"]);

/** Who connects an app: owners and admins for the company (`workspace`), or each member. */
export const IntegrationAudience = Schema.Literals(["workspace", "personal"]);

/** An app people can connect: from the built-in catalog, or added by the workspace (`custom`). */
export const CatalogEntry = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  domain: Schema.String,
  summary: Schema.String,
  audience: IntegrationAudience,
  custom: Schema.Boolean,
});

export type CatalogEntry = typeof CatalogEntry.Type;

export const SkillSource = Schema.Literals(["skills.sh", "custom"]);

/** A workspace skill as members see it in lists. */
export const SkillSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  source: SkillSource,
  /** The skills.sh id the copy was made from; null for custom skills. */
  sourceId: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
  addedBy: Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.String })),
  fileCount: Schema.Number,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});

export type SkillSummary = typeof SkillSummary.Type;

/** A skill with its instructions, to read before enabling it. */
export const SkillDetail = Schema.Struct({
  ...SkillSummary.fields,
  content: Schema.String,
  files: Schema.Array(Schema.Struct({ path: Schema.String, size: Schema.Number })),
});

export type SkillDetail = typeof SkillDetail.Type;

/** A skills.sh search result. */
export const SkillsShResult = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  source: Schema.String,
  installs: Schema.Number,
  /** This workspace already has a copy. */
  installed: Schema.Boolean,
});

export type SkillsShResult = typeof SkillsShResult.Type;

const SkillErrors = [NotFound, NoActiveWorkspace];

/** A skill just added: its id, and the transaction to await in the synced skills. */
export const AddedSkill = Schema.Struct({ id: Schema.String, txid: Schema.Number });

/** Skills shared by everyone in the active workspace. Any member can add, enable or remove one. */
export class SkillsApi extends HttpApiGroup.make("skills")
  .add(
    HttpApiEndpoint.get("list", "/", { success: Schema.Array(SkillSummary), error: SkillErrors }),
    HttpApiEndpoint.get("discover", "/discover", {
      query: { q: Schema.String },
      success: Schema.Array(SkillsShResult),
      error: [...SkillErrors, UpstreamUnavailable],
    }),
    /** A skill written (or uploaded) in the CRM. It starts enabled: its author has read it. */
    HttpApiEndpoint.post("create", "/", {
      payload: Schema.Struct({
        name: Schema.String,
        description: Schema.String,
        content: Schema.String,
      }),
      success: AddedSkill,
      error: [...SkillErrors, Invalid],
    }),
    /** Copies a skill from skills.sh into the workspace, enabled. */
    HttpApiEndpoint.post("install", "/install", {
      payload: Schema.Struct({ sourceId: Schema.String }),
      success: AddedSkill,
      error: [...SkillErrors, Invalid, UpstreamUnavailable],
    }),
    HttpApiEndpoint.get("get", "/:id", {
      params: { id: Schema.String },
      success: SkillDetail,
      error: SkillErrors,
    }),
    HttpApiEndpoint.patch("update", "/:id", {
      params: { id: Schema.String },
      payload: Schema.Struct({ enabled: Schema.Boolean }),
      success: TxId,
      error: SkillErrors,
    }),
    HttpApiEndpoint.delete("remove", "/:id", {
      params: { id: Schema.String },
      success: TxId,
      error: SkillErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/skills") {}

/** Where a remembered source came from (see `@comp/memory`). */
export const MemorySourceKind = Schema.Literals([
  "website_research",
  "research",
  "member_note",
  "agent_fact",
  "chat",
  "email",
]);

/** One remembered fact. Supermemory extracts facts from sources in the background. */
export const MemoryFact = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  /** Lasting (from the profile) rather than current. */
  isStatic: Schema.Boolean,
  /** Supermemory inferred it from several sources rather than reading it in one. */
  isInference: Schema.Boolean,
  createdAt: Schema.String,
});

export type MemoryFact = typeof MemoryFact.Type;

export const MemorySource = Schema.Struct({
  id: Schema.String,
  kind: Schema.NullOr(MemorySourceKind),
  title: Schema.String,
  status: Schema.Literals(["processing", "done", "failed"]),
  updatedAt: Schema.String,
});

export type MemorySource = typeof MemorySource.Type;

/** A source with its text and when it was first saved, for its record sheet. */
export const MemorySourceDetail = Schema.Struct({
  ...MemorySource.fields,
  content: Schema.String,
  createdAt: Schema.String,
});

export type MemorySourceDetail = typeof MemorySourceDetail.Type;

/** A workspace's or a record's memory, as the Workspace knowledge page and record sheets show it. */
export const Knowledge = Schema.Struct({
  /** False when the API has no memory store configured. */
  enabled: Schema.Boolean,
  /** The lasting summary (Supermemory's profile), then everything else, newest first. */
  profile: Schema.Array(Schema.Struct({ id: Schema.String, text: Schema.String })),
  facts: Schema.Array(MemoryFact),
  sources: Schema.Array(MemorySource),
});

export type Knowledge = typeof Knowledge.Type;

const GraphRelation = Schema.Literals(["updates", "extends", "derives"]);

/**
 * The graph's core: the workspace (or the company, on its Knowledge tab) that every source links
 * back to, as in comp-neo. The record's website research is the core once it lands (ADR 0026);
 * until then the core is drawn under this id, not stored, so it never opens as a source.
 */
export const MEMORY_CORE_ID = "memory-core";

/**
 * Sources and their facts in the shape `@supermemory/memory-graph` draws: each document is a
 * source, each memory a fact extracted from it, plus the core (`MEMORY_CORE_ID`) they link to.
 * The client builds it from the synced copy with `toMemoryGraph` (`@comp/core/memory`, ADR 0037).
 */
export const MemoryGraph = Schema.Struct({
  documents: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.NullOr(Schema.String),
      summary: Schema.NullOr(Schema.String),
      documentType: Schema.String,
      createdAt: Schema.String,
      updatedAt: Schema.String,
      memories: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          memory: Schema.String,
          content: Schema.NullOr(Schema.String),
          isStatic: Schema.Boolean,
          spaceId: Schema.String,
          isLatest: Schema.Boolean,
          isForgotten: Schema.Boolean,
          forgetAfter: Schema.NullOr(Schema.String),
          forgetReason: Schema.NullOr(Schema.String),
          version: Schema.Number,
          parentMemoryId: Schema.NullOr(Schema.String),
          rootMemoryId: Schema.NullOr(Schema.String),
          createdAt: Schema.String,
          updatedAt: Schema.String,
          relation: Schema.NullOr(GraphRelation),
          updatesMemoryId: Schema.NullOr(Schema.String),
          nextVersionId: Schema.NullOr(Schema.String),
          memoryRelations: Schema.NullOr(Schema.Record(Schema.String, GraphRelation)),
        }),
      ),
    }),
  ),
  totals: Schema.Struct({ sources: Schema.Number, facts: Schema.Number }),
});

export type MemoryGraph = typeof MemoryGraph.Type;

/** A fact that matches a search, with the source it came from. */
export const MemoryHit = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  sourceId: Schema.NullOr(Schema.String),
});

export type MemoryHit = typeof MemoryHit.Type;

const MemoryErrors = [NotFound, NoActiveWorkspace, Invalid, UpstreamUnavailable];

/**
 * The optional record a memory call is about (at most one); without one, the workspace's own
 * memory.
 */
const MemoryTarget = {
  companyId: Schema.optional(Schema.String),
  contactId: Schema.optional(Schema.String),
  dealId: Schema.optional(Schema.String),
};

/**
 * Workspace and record memory. Any member reads and writes it; the memory store's key stays
 * in the API.
 */
export class MemoryApi extends HttpApiGroup.make("memory")
  .add(
    HttpApiEndpoint.get("workspace", "/", { success: Knowledge, error: MemoryErrors }),
    HttpApiEndpoint.get("search", "/search", {
      query: { ...MemoryTarget, q: Schema.String },
      success: Schema.Array(MemoryHit),
      error: MemoryErrors,
    }),
    HttpApiEndpoint.get("source", "/sources/:id", {
      params: { id: Schema.String },
      query: MemoryTarget,
      success: MemorySourceDetail,
      error: MemoryErrors,
    }),
    /** Deletes a source and every fact read from it. */
    HttpApiEndpoint.delete("deleteSource", "/sources/:id", {
      params: { id: Schema.String },
      query: MemoryTarget,
      success: HttpApiSchema.NoContent,
      error: MemoryErrors,
    }),
    HttpApiEndpoint.get("company", "/companies/:id", {
      params: { id: Schema.String },
      success: Knowledge,
      error: MemoryErrors,
    }),
    HttpApiEndpoint.get("contact", "/contacts/:id", {
      params: { id: Schema.String },
      success: Knowledge,
      error: MemoryErrors,
    }),
    HttpApiEndpoint.get("deal", "/deals/:id", {
      params: { id: Schema.String },
      success: Knowledge,
      error: MemoryErrors,
    }),
    /**
     * A note in a member's own words, under the id the browser chose (`newNoteSourceId`, store id
     * `note-<uuid>`). Its source row is written at once and `txid` returned to await in the memory
     * sources shape; facts appear once the store has read it.
     */
    HttpApiEndpoint.post("addNote", "/notes", {
      payload: Schema.Struct({ ...MemoryTarget, id: Schema.String, text: Schema.String }),
      success: TxId,
      error: MemoryErrors,
    }),
    /** Reads the website again (context.dev) and replaces the earlier research. Not for contacts or deals. */
    HttpApiEndpoint.post("research", "/research", {
      payload: Schema.Struct(MemoryTarget),
      success: HttpApiSchema.NoContent,
      error: MemoryErrors,
    }),
    HttpApiEndpoint.post("forget", "/forget", {
      payload: Schema.Struct({ ...MemoryTarget, factId: Schema.String }),
      success: HttpApiSchema.NoContent,
      error: MemoryErrors,
    }),
    /**
     * Starts refreshing the workspace's stale fact copies (`MEMORY_FACTS_SYNC_PATH`) and returns
     * at once; the copies arrive through sync. ⌘K calls it when it opens.
     */
    HttpApiEndpoint.post("refresh", "/refresh", {
      success: HttpApiSchema.NoContent,
      error: MemoryErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/memory") {}

/** The caller may see the record but not change it this way; `message` is shown to the user. */
export class Forbidden extends Schema.TaggedError<Forbidden>()(
  "Forbidden",
  { message: Schema.String },
  { httpApiStatus: 403 },
) {}

/** The agent didn't answer; the chat can't start or load right now. */
export class AgentUnavailable extends Schema.TaggedError<AgentUnavailable>()(
  "AgentUnavailable",
  { message: Schema.String },
  { httpApiStatus: 502 },
) {}

/** Chats with the agent (ADR 0018). Rules in `@comp/core/chat`. */
export const CreateChat = Schema.Struct({
  /** Made in the browser: `createId("cht")`. */
  id: Schema.String,
  title: Schema.String,
  /** `manual` (the default), `auto` or `bypass` (ADR 0019). */
  permissionMode: Schema.optional(Schema.String),
  /**
   * The record the chat is about, from a record sheet's Agent tab (ADR 0024): `company`,
   * `contact` or `deal`, and its id. The agent reads it before each turn.
   */
  recordKind: Schema.optional(Schema.NullOr(Schema.String)),
  recordId: Schema.optional(Schema.NullOr(Schema.String)),
});

export const UpdateChat = Schema.Struct({
  title: Schema.optional(Schema.String),
  permissionMode: Schema.optional(Schema.String),
});

/** The eve session a new chat talks to, through `/api/chats/:id/agent`. */
export const ChatCreated = Schema.Struct({ txid: Schema.Number, sessionId: Schema.String });

/**
 * A chat's saved events and the stream cursor after them, for `useEveAgent`'s `initialEvents`
 * and `initialSession`. Events are eve's stream events, passed through unchanged.
 */
export const ChatHistory = Schema.Struct({
  session: Schema.Struct({ sessionId: Schema.String, streamIndex: Schema.Number }),
  events: Schema.Array(Schema.Unknown),
});

export type ChatHistory = typeof ChatHistory.Type;

const ChatErrors = [NotFound, NoActiveWorkspace, Invalid, Forbidden, AgentUnavailable];

/** A message sent while the agent works, and the task it's working on (the last request). */
export const FollowUp = Schema.Struct({
  message: Schema.String,
  task: Schema.String,
});

/** `steer` redirects the running turn now; `queue` waits for it to finish. */
export const FollowUpMode = Schema.Struct({ mode: Schema.Literals(["steer", "queue"]) });

/** A file to attach to a chat message: its name (which sets its type) and size in bytes. */
export const ChatFileStart = Schema.Struct({ filename: Schema.String, size: Schema.Number });

/** Straight to storage with a token (Vercel Blob), or through the API (development). */
export const ChatFileUpload = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("direct"),
    pathname: Schema.String,
    token: Schema.String,
    contentType: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("api") }),
]);

/** A file's bytes as base64, for uploads through the API. */
export const ChatFileBytes = Schema.Struct({ filename: Schema.String, data: Schema.String });

/** A file the browser uploaded itself, to check. */
export const ChatFileUploaded = Schema.Struct({ filename: Schema.String, url: Schema.String });

/** A stored chat file. */
export const ChatFile = Schema.Struct({ url: Schema.String, mediaType: Schema.String });

export class ChatsApi extends HttpApiGroup.make("chats")
  .add(
    /** Keeps an eve session ready for the caller's next chat (10 minutes, in Redis). */
    HttpApiEndpoint.post("recommend", "/recommend", {
      payload: Schema.Struct({
        chatId: Schema.NullOr(Schema.String),
        draft: Schema.String.check(Schema.isMaxLength(256)),
        context: Schema.optional(
          Schema.Struct({
            kind: Schema.String.check(Schema.isMaxLength(32)),
            id: Schema.String.check(Schema.isMaxLength(128)),
            name: Schema.String.check(Schema.isMaxLength(256)),
            detail: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
          }),
        ),
      }),
      success: Schema.Array(Schema.String),
      error: ChatErrors,
    }),
    HttpApiEndpoint.post("prewarm", "/prewarm", {
      success: HttpApiSchema.NoContent,
      error: ChatErrors,
    }),
    HttpApiEndpoint.post("create", "/", {
      payload: CreateChat,
      success: ChatCreated,
      error: ChatErrors,
    }),
    HttpApiEndpoint.patch("update", "/:id", {
      params: { id: Schema.String },
      payload: UpdateChat,
      success: TxId,
      error: ChatErrors,
    }),
    HttpApiEndpoint.delete("remove", "/:id", {
      params: { id: Schema.String },
      success: TxId,
      error: ChatErrors,
    }),
    HttpApiEndpoint.get("history", "/:id/history", {
      params: { id: Schema.String },
      success: ChatHistory,
      error: ChatErrors,
    }),
    /** Whether a message sent mid-turn redirects the turn or waits for it (a Jev judgement). */
    HttpApiEndpoint.post("followUp", "/:id/follow-up", {
      params: { id: Schema.String },
      payload: FollowUp,
      success: FollowUpMode,
      error: ChatErrors,
    }),
    /** Starts attaching a file to a message: how the browser should send it. */
    HttpApiEndpoint.post("startFile", "/:id/files", {
      params: { id: Schema.String },
      payload: ChatFileStart,
      success: ChatFileUpload,
      error: ChatErrors,
    }),
    /** Stores a file's bytes sent through the API. */
    HttpApiEndpoint.post("storeFile", "/:id/files/bytes", {
      params: { id: Schema.String },
      payload: ChatFileBytes,
      success: ChatFile,
      error: ChatErrors,
    }),
    /** Checks a file the browser uploaded to storage itself. */
    HttpApiEndpoint.post("confirmFile", "/:id/files/confirm", {
      params: { id: Schema.String },
      payload: ChatFileUploaded,
      success: ChatFile,
      error: ChatErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/chats") {}

/** The caller's whole sidebar row: pins, folders and the Recents order (`@comp/core/chat`). */
export const SaveSidebar = Schema.Struct({
  /** Made in the browser on the first save: `createId("sbr")`. */
  id: Schema.String,
  pinned: StoredPinned,
  folders: StoredFolders,
  /** Absent from older clients: the saved order stays as it was. */
  recentOrder: Schema.optional(StoredRecent),
});

export class SidebarApi extends HttpApiGroup.make("sidebar")
  .add(HttpApiEndpoint.put("save", "/", { payload: SaveSidebar, success: TxId, error: ChatErrors }))
  .middleware(Authentication)
  .prefix("/sidebar") {}

/** A new custom field (`@comp/core/fields`); its key is made from the label. */
export const CreateField = Schema.Struct({
  /** `createId("fdf")`. */
  id: Schema.String,
  /** `company`, `contact` or `deal`. */
  entity: Schema.String,
  label: Schema.String,
  /** One of `FIELD_TYPES`; fixed once created. */
  type: Schema.String,
  agent_filled: Schema.optional(Schema.Boolean),
  agent_brief: Schema.optional(Text),
  required: Schema.optional(Schema.Boolean),
  show_on_sheet: Schema.optional(Schema.Boolean),
  show_on_table: Schema.optional(Schema.Boolean),
  show_on_filter: Schema.optional(Schema.Boolean),
  /** Select fields: the options in order, each with a `createId("fop")` id. */
  options: Schema.optional(
    Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
  ),
});

export const UpdateField = Schema.Struct({
  label: Schema.optional(Schema.String),
  agent_filled: Schema.optional(Schema.Boolean),
  agent_brief: Patchable,
  required: Schema.optional(Schema.Boolean),
  show_on_sheet: Schema.optional(Schema.Boolean),
  show_on_table: Schema.optional(Schema.Boolean),
  show_on_filter: Schema.optional(Schema.Boolean),
  /** True archives the field (hidden everywhere, values kept), false restores it. */
  archived: Schema.optional(Schema.Boolean),
});

/** A field's value on one record. `null` clears it. Select values are option ids. */
export const PutFieldValue = Schema.Struct({
  /** `createId("fvl")` for a value the record doesn't have yet; ignored when it has one. */
  id: Schema.optional(Schema.String),
  field_id: Schema.String,
  record_id: Schema.String,
  value: Schema.NullOr(Schema.Union([Schema.String, Schema.Number, Schema.Boolean])),
});

const FieldErrors = [NotFound, NoActiveWorkspace, Invalid];

/**
 * "Fill the rest" would touch more records than the `fill-field` workflow allows (its `fill`
 * step's `maxItems`). An owner or admin can raise the limit in the workflow.
 */
export class FillTooLarge extends Schema.TaggedError<FillTooLarge>()(
  "FillTooLarge",
  { message: Schema.String, count: Schema.Number, max: Schema.Number },
  { httpApiStatus: 400 },
) {}

/** How many records "Fill the rest" would fill, before it starts (spec 9.1). */
export const FillEstimate = Schema.Struct({
  /** Records of the field's entity that have no value (with `refill`, or an agent's value). */
  count: Schema.Number,
  /** The most the `fill-field` workflow fills in one run. */
  max: Schema.Number,
  entity: Schema.String,
  label: Schema.String,
});

/** A press of "Fill the rest": `pressId` is made per press, so a double press starts one run. */
export const StartFill = Schema.Struct({
  pressId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  /** Replace values an agent set earlier (the brief changed). Never a member's values. */
  refill: Schema.optional(Schema.Boolean),
});

/** The run that fills the field; `existing` when one was already going for it. */
export const StartedRun = Schema.Struct({ runId: Schema.String, existing: Schema.Boolean });

/** Custom fields of companies, contacts and deals; reads sync through the `FIELD_*` shapes. */
export class FieldsApi extends HttpApiGroup.make("fields")
  .add(
    HttpApiEndpoint.post("create", "/", {
      payload: CreateField,
      success: TxId,
      error: FieldErrors,
    }),
    HttpApiEndpoint.patch("update", "/:id", {
      params: { id: Schema.String },
      payload: UpdateField,
      success: TxId,
      error: FieldErrors,
    }),
    /** Sets the order of an entity's fields: `ids` first to last. */
    HttpApiEndpoint.put("reorder", "/order", {
      payload: Schema.Struct({ entity: Schema.String, ids: Schema.Array(Schema.String) }),
      success: TxId,
      error: FieldErrors,
    }),
    HttpApiEndpoint.post("createOption", "/:id/options", {
      params: { id: Schema.String },
      payload: Schema.Struct({ id: Schema.String, label: Schema.String }),
      success: TxId,
      error: FieldErrors,
    }),
    HttpApiEndpoint.patch("updateOption", "/:id/options/:optionId", {
      params: { id: Schema.String, optionId: Schema.String },
      payload: Schema.Struct({
        label: Schema.optional(Schema.String),
        /** True hides the option from pickers; values that use it keep it. */
        archived: Schema.optional(Schema.Boolean),
      }),
      success: TxId,
      error: FieldErrors,
    }),
    HttpApiEndpoint.put("reorderOptions", "/:id/options/order", {
      params: { id: Schema.String },
      payload: Schema.Struct({ ids: Schema.Array(Schema.String) }),
      success: TxId,
      error: FieldErrors,
    }),
    HttpApiEndpoint.put("putValue", "/values", {
      payload: PutFieldValue,
      success: TxId,
      error: FieldErrors,
    }),
    /** "Fill the rest", step 1: how many records it would fill (`?refill=1` for "Fill again"). */
    HttpApiEndpoint.get("fillEstimate", "/:id/fill/estimate", {
      params: { id: Schema.String },
      query: { refill: Schema.optional(Schema.String) },
      success: FillEstimate,
      error: FieldErrors,
    }),
    /**
     * "Fill the rest": a manual run of the workspace's `fill-field` system workflow (spec 9.1).
     * One live run per field: a second press answers the run that is already going.
     */
    HttpApiEndpoint.post("fill", "/:id/fill", {
      params: { id: Schema.String },
      payload: StartFill,
      success: StartedRun,
      error: [...FieldErrors, FillTooLarge, AgentUnavailable],
    }),
  )
  .middleware(Authentication)
  .prefix("/fields") {}

/** A workspace's CRM settings (ADR 0024); the row also syncs (`WORKSPACE_SETTINGS_SYNC_PATH`). */
export const WorkspaceSettings = Schema.Struct({ reporting_currency: Schema.String });

/**
 * The reporting currency: totals add deals' amounts converted into it. Changing it converts every
 * open deal again in the same transaction.
 */
export class WorkspaceSettingsApi extends HttpApiGroup.make("workspaceSettings")
  .add(
    HttpApiEndpoint.put("saveProfile", "/company-fields", {
      payload: Schema.Struct({
        workspaceId: Schema.String,
        key: Schema.Literals(["industry", "employee_count", "city", "country"]),
        options: Schema.NullOr(Schema.Array(Schema.String)),
        previous: Schema.NullOr(Schema.Array(Schema.String)),
        rename: Schema.optional(Schema.Struct({ from: Schema.String, to: Schema.String })),
      }),
      success: TxId,
      error: RecordErrors,
    }),
    HttpApiEndpoint.get("get", "/", { success: WorkspaceSettings, error: RecordErrors }),
    HttpApiEndpoint.put("save", "/", {
      payload: WorkspaceSettings,
      success: TxId,
      error: RecordErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/workspace-settings") {}

/**
 * A workspace's own rate: one `currency` is `rate` units of the reporting currency. It wins over
 * the fetched rate, and open deals in that currency are converted again.
 */
export class ExchangeRatesApi extends HttpApiGroup.make("exchangeRates")
  .add(
    HttpApiEndpoint.put("setManual", "/manual/:currency", {
      params: { currency: Schema.String },
      payload: Schema.Struct({ rate: Schema.String }),
      success: TxId,
      error: RecordErrors,
    }),
    /** Goes back to the fetched rate. */
    HttpApiEndpoint.delete("clearManual", "/manual/:currency", {
      params: { currency: Schema.String },
      success: TxId,
      error: RecordErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/exchange-rates") {}

export const CreateSavedView = Schema.Struct({
  /** `createId("svw")`. */
  id: Schema.String,
  /** `company`, `contact` or `deal`. */
  entity: Schema.String,
  name: Schema.String,
  /** The list's URL query, without `?`. */
  query: Schema.String,
  shared: Schema.optional(Schema.Boolean),
});

export const UpdateSavedView = Schema.Struct({
  name: Schema.optional(Schema.String),
  query: Schema.optional(Schema.String),
  shared: Schema.optional(Schema.Boolean),
});

/**
 * Saved list views. The caller owns what they create; a shared view is seen and edited by every
 * member, a personal one only by its owner.
 */
export class SavedViewsApi extends HttpApiGroup.make("savedViews")
  .add(...recordEndpoints(CreateSavedView, UpdateSavedView))
  .middleware(Authentication)
  .prefix("/saved-views") {}

/** The workspace's website tracking: its public key, or `null` while tracking is off. */
export const TrackingSettings = Schema.Struct({ key: Schema.NullOr(Schema.String) });

const TrackingErrors = [NotFound, NoActiveWorkspace];

/**
 * Website tracking for members: turn the snippet on or off, and read a company's or contact's
 * website activity (`null` when it has no visits). The snippet's own public endpoints are raw
 * routes in apps/api (`TRACKING_COLLECT_PATH`, `TRACKING_IDENTIFY_PATH`).
 */
export class TrackingApi extends HttpApiGroup.make("tracking")
  .add(
    HttpApiEndpoint.get("settings", "/", { success: TrackingSettings, error: TrackingErrors }),
    /** Turns tracking on with a new key; keeps the existing key when it is already on. */
    HttpApiEndpoint.post("enable", "/", {
      success: Schema.Struct({ ...TrackingSettings.fields, ...TxId.fields }),
      error: TrackingErrors,
    }),
    /** Turns tracking off: the key stops working. Stored visits stay. */
    HttpApiEndpoint.delete("disable", "/", {
      success: TxId,
      error: TrackingErrors,
    }),
    HttpApiEndpoint.get("company", "/companies/:id", {
      params: { id: Schema.String },
      success: Schema.NullOr(WebsiteActivity),
      error: TrackingErrors,
    }),
    HttpApiEndpoint.get("contact", "/contacts/:id", {
      params: { id: Schema.String },
      success: Schema.NullOr(WebsiteActivity),
      error: TrackingErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/tracking") {}

/** A member's decision on a fact the agent proposed for a contact (ADR 0024). */
export const DecideContactFact = Schema.Struct({
  /** `applied` (the contact column already took the value) or `dismissed`. */
  status: Schema.String,
});

/** What the agent learned about records, as members act on it (ADR 0024). */
export class IntelApi extends HttpApiGroup.make("intel")
  .add(
    HttpApiEndpoint.patch("decideFact", "/contact-facts/:id", {
      params: { id: Schema.String },
      payload: DecideContactFact,
      success: TxId,
      error: RecordErrors,
    }),
  )
  .middleware(Authentication) {}

const UsageLine = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  calls: Schema.Number,
  priceMicro: Schema.Number,
  /** What the calls cost us; admins only, otherwise null. */
  costMicro: Schema.NullOr(Schema.Number),
});

/**
 * A workspace's paid calls in one month (ADR 0027): totals, then by day, by member, by what ran
 * them (chats, research on new records, record actions) and by job. Prices in micro-USD.
 */
export const UsageSummary = Schema.Struct({
  month: Schema.String,
  /** The month it is now (UTC), for the month picker. */
  currentMonth: Schema.String,
  calls: Schema.Number,
  priceMicro: Schema.Number,
  costMicro: Schema.NullOr(Schema.Number),
  markupBps: Schema.Number,
  days: Schema.Array(Schema.Struct({ day: Schema.String, priceMicro: Schema.Number })),
  members: Schema.Array(UsageLine),
  origins: Schema.Array(UsageLine),
  jobs: Schema.Array(UsageLine),
});

/** What research and actions on one record have cost, for its Agent tab. */
export const RecordUsage = Schema.Struct({ calls: Schema.Number, priceMicro: Schema.Number });

export class UsageApi extends HttpApiGroup.make("usage")
  .add(
    HttpApiEndpoint.get("summary", "/", {
      query: { month: Schema.optional(Schema.String) },
      success: UsageSummary,
      error: RecordErrors,
    }),
    HttpApiEndpoint.get("record", "/records/:id", {
      params: { id: Schema.String },
      success: RecordUsage,
      error: RecordErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/usage") {}

/**
 * The month's paid calls as CSV, one row per call: the billing hand-off (a raw route in
 * apps/api). `?month=YYYY-MM`; admins also get the cost column.
 */
export const USAGE_EXPORT_PATH = "/api/usage/export";

/**
 * Workflows (spec 7, 8; ADR 0038). Runs, steps and items sync through the `WORKFLOW_*` shapes;
 * these endpoints are the writes and the reads that never sync: step code, versions, the compare
 * diff and a run's outputs and logs. Owners and admins change system workflows; any member
 * changes the workspace's own; everyone reads them and starts manual runs.
 */
export class WorkflowProblems extends Schema.TaggedError<WorkflowProblems>()(
  "WorkflowProblems",
  {
    message: Schema.String,
    /** What must be fixed first, each with where it is (`nodes[2].code`). */
    problems: Schema.Array(Schema.Struct({ path: Schema.String, message: Schema.String })),
    /**
     * True when the change touched a system check's locked parts (ADR 0057): its built-in step,
     * that step's edges, its triggers, its manual input or its name. No retry changes that.
     */
    locked: Schema.optionalKey(Schema.Boolean),
  },
  { httpApiStatus: 400 },
) {}

export const WorkflowProblem = Schema.Struct({ path: Schema.String, message: Schema.String });

const WorkflowPort = Schema.Struct({ name: Schema.String, description: Schema.String });

/** A step as the editor shows it: its definition without code, and whether it has code. */
export const WorkflowGraphNode = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  label: Schema.String,
  /** `read`, `process`, `write`, `notify`, `agent`, `wait`, or `builtin` for a check's own step. */
  kind: Schema.String,
  inputs: Schema.Array(WorkflowPort),
  outputs: Schema.Array(WorkflowPort),
  tools: Schema.Array(
    Schema.Struct({
      kind: Schema.String,
      tool: Schema.optional(Schema.String),
      connectionId: Schema.optional(Schema.String),
      access: Schema.optional(Schema.String),
    }),
  ),
  agent: Schema.NullOr(
    Schema.Struct({
      skill: Schema.String,
      task: Schema.String,
      returns: Schema.Array(
        Schema.Struct({ name: Schema.String, type: Schema.String, description: Schema.String }),
      ),
      permissionMode: Schema.String,
      timeout: Schema.optional(Schema.String),
    }),
  ),
  each: Schema.NullOr(
    Schema.Struct({
      from: Schema.String,
      batch: Schema.Number,
      maxItems: Schema.Number,
      failWhen: Schema.String,
    }),
  ),
  hasCode: Schema.Boolean,
  /** A check's built-in step (ADR 0057): what the API runs. Locked; shown with "Built in". */
  builtin: Schema.optionalKey(Schema.Struct({ action: Schema.String })),
});

/** A definition without step code: steps, edges, triggers and the manual input. */
export const WorkflowGraph = Schema.Struct({
  nodes: Schema.Array(WorkflowGraphNode),
  edges: Schema.Array(Schema.Struct({ from: Schema.String, to: Schema.String })),
  /** `{ type: "event", event, enabled }` or `{ type: "schedule", schedule, enabled }`. */
  triggers: Schema.Array(Schema.Unknown),
  manual: Schema.NullOr(Schema.Unknown),
});

export type WorkflowGraph = typeof WorkflowGraph.Type;

/** One workflow as the editor opens it. */
export const WorkflowDetail = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  /** `draft`, `active`, `paused` or `archived`. */
  status: Schema.String,
  /** `repeated_failures` or `publisher_left` while suspended. */
  suspendedReason: Schema.NullOr(Schema.String),
  system: Schema.Boolean,
  presetKey: Schema.NullOr(Schema.String),
  presetVersion: Schema.NullOr(Schema.Number),
  /** The newer preset version a changed system workflow could take (Compare, Reset to default). */
  presetUpdate: Schema.NullOr(Schema.Number),
  customized: Schema.Boolean,
  /** Whether the caller may change it (owners and admins only for a system workflow). */
  canEdit: Schema.Boolean,
  activeRevision: Schema.NullOr(Schema.Number),
  /** The draft is not the active version: "Publish changes". */
  draftDiffers: Schema.Boolean,
  /** The draft's fingerprint: publish sends it back, and a draft that changed since is refused. */
  draftVersion: Schema.optional(Schema.String),
  /**
   * The synced `workflow.draft_revision` (ADR 0042), bumped by every draft write. Publish takes it
   * as `draftRevision` in place of `draftVersion` when the editor reads the draft from the shape.
   */
  draftRevision: Schema.optional(Schema.Number),
  definition: WorkflowGraph,
  /** What must be fixed before the draft can publish. */
  problems: Schema.Array(WorkflowProblem),
});

export type WorkflowDetail = typeof WorkflowDetail.Type;

export const CreateWorkflow = Schema.Struct({
  /** Made in the browser: `createId(ID_PREFIXES.workflow)`. */
  id: Schema.String,
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  /** The member's request: the first message of the workflow's chat. */
  message: Schema.optional(Schema.String.check(Schema.isMaxLength(20_000))),
});

export const UpdateWorkflow = Schema.Struct({
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
});

export const PublishWorkflow = Schema.Struct({
  note: Schema.String,
  /** The `draftVersion` the member reviewed; publish refuses a draft that changed since. */
  draftVersion: Schema.optional(Schema.String),
  /** Or the synced `draft_revision` the member reviewed (ADR 0042), with the same rule. */
  draftRevision: Schema.optional(Schema.Number),
});

export const PublishedWorkflow = Schema.Struct({ txid: Schema.Number, revision: Schema.Number });

/** One published version, newest first. Preview runs' versions are never listed. */
export const WorkflowVersionSummary = Schema.Struct({
  id: Schema.String,
  revision: Schema.Number,
  /** `member`, `preset` or `preset_reset`. */
  source: Schema.String,
  publishedBy: Schema.NullOr(Schema.String),
  publishedByName: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  active: Schema.Boolean,
});

export const WorkflowVersionDetail = Schema.Struct({
  ...WorkflowVersionSummary.fields,
  definition: WorkflowGraph,
});

/** One step in the compare view: its state and a line diff of its code. */
export const WorkflowStepComparison = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  /** `added`, `removed`, `changed` or `same`. */
  status: Schema.String,
  /** Settings other than the code changed (name, grants, inputs, agent settings). */
  settingsChanged: Schema.Boolean,
  /** Unified-style lines: `+ `, `- ` or `  ` then the line. Empty when the code is the same. */
  codeDiff: Schema.String,
});

/** A system workflow against its preset (Compare, spec 8.7). */
export const WorkflowComparison = Schema.Struct({
  presetKey: Schema.String,
  presetVersion: Schema.Number,
  /** What was compared: the draft or the active version. */
  against: Schema.String,
  steps: Schema.Array(WorkflowStepComparison),
  edgesChanged: Schema.Boolean,
  triggersChanged: Schema.Boolean,
  manualChanged: Schema.Boolean,
  same: Schema.Boolean,
});

export const BulkWorkflowAction = Schema.Struct({
  action: Schema.Literals(["pause", "resume", "archive"]),
  ids: Schema.Array(Schema.String).check(Schema.isMaxLength(200)),
});

export const BulkWorkflowResult = Schema.Struct({
  txid: Schema.Number,
  /** The workflows that changed. */
  done: Schema.Array(Schema.String),
  /** The ones left as they were, and why. */
  skipped: Schema.Array(Schema.Struct({ id: Schema.String, message: Schema.String })),
});

/** A manual run: `requestKey` is made per press, so a double press starts one run. */
export const RunWorkflow = Schema.Struct({
  requestKey: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  /** The manual input, when the workflow declares one. */
  input: Schema.optional(Schema.JsonObject),
});

export const PreviewWorkflow = Schema.Struct({
  input: Schema.optional(Schema.JsonObject),
});

export const WorkflowRunStarted = Schema.Struct({
  runId: Schema.String,
  existing: Schema.Boolean,
});

export const WorkflowStepItemDetail = Schema.Struct({
  index: Schema.Number,
  status: Schema.String,
  /** The batch: record ids, as the plan step listed them. */
  items: Schema.Unknown,
  output: Schema.Unknown,
  error: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.String),
  finishedAt: Schema.NullOr(Schema.String),
});

export const WorkflowStepRunDetail = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  status: Schema.String,
  output: Schema.Unknown,
  error: Schema.NullOr(Schema.String),
  wouldDo: Schema.Unknown,
  log: Schema.NullOr(Schema.String),
  resumeState: Schema.Unknown,
  resumeAt: Schema.NullOr(Schema.String),
  attempt: Schema.Number,
  sessionId: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.String),
  finishedAt: Schema.NullOr(Schema.String),
  /** An `each` step's batches, in index order; empty for other steps. */
  items: Schema.Array(WorkflowStepItemDetail),
});

/** One run with what never syncs: inputs, outputs, logs and wait state. */
export const WorkflowRunDetail = Schema.Struct({
  id: Schema.String,
  workflowId: Schema.String,
  versionId: Schema.String,
  status: Schema.String,
  triggerType: Schema.String,
  input: Schema.Unknown,
  error: Schema.NullOr(Schema.String),
  skippedReason: Schema.NullOr(Schema.String),
  startedBy: Schema.NullOr(Schema.String),
  subjectKind: Schema.NullOr(Schema.String),
  subjectId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  startedAt: Schema.NullOr(Schema.String),
  finishedAt: Schema.NullOr(Schema.String),
  steps: Schema.Array(WorkflowStepRunDetail),
});

/** A record's workflow runs, newest first (record history, spec 8.9). */
export const WorkflowSubjectRun = Schema.Struct({
  id: Schema.String,
  workflowId: Schema.String,
  workflowName: Schema.String,
  status: Schema.String,
  triggerType: Schema.String,
  error: Schema.NullOr(Schema.String),
  skippedReason: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  finishedAt: Schema.NullOr(Schema.String),
});

const WorkflowErrors = [
  NotFound,
  NoActiveWorkspace,
  Invalid,
  Forbidden,
  AgentUnavailable,
  WorkflowProblems,
];

const WorkflowIdParam = { id: Schema.String };

export class WorkflowsApi extends HttpApiGroup.make("workflows")
  .add(
    /** An empty draft; with `message`, its chat starts with the member's request. */
    HttpApiEndpoint.post("create", "/", {
      payload: CreateWorkflow,
      success: TxId,
      error: WorkflowErrors,
    }),
    HttpApiEndpoint.get("get", "/:id", {
      params: WorkflowIdParam,
      success: WorkflowDetail,
      error: WorkflowErrors,
    }),
    HttpApiEndpoint.patch("update", "/:id", {
      params: WorkflowIdParam,
      payload: UpdateWorkflow,
      success: TxId,
      error: WorkflowErrors,
    }),
    /** One step's code, from the draft (the Code tab). */
    HttpApiEndpoint.get("stepCode", "/:id/steps/:key", {
      params: { id: Schema.String, key: Schema.String },
      success: Schema.Struct({ key: Schema.String, code: Schema.NullOr(Schema.String) }),
      error: WorkflowErrors,
    }),
    HttpApiEndpoint.post("publish", "/:id/publish", {
      params: WorkflowIdParam,
      payload: PublishWorkflow,
      success: PublishedWorkflow,
      error: WorkflowErrors,
    }),
    HttpApiEndpoint.get("versions", "/:id/versions", {
      params: WorkflowIdParam,
      success: Schema.Array(WorkflowVersionSummary),
      error: WorkflowErrors,
    }),
    HttpApiEndpoint.get("version", "/:id/versions/:versionId", {
      params: { id: Schema.String, versionId: Schema.String },
      success: WorkflowVersionDetail,
      error: WorkflowErrors,
    }),
    /** Makes a version the draft again; publish to make it active. */
    HttpApiEndpoint.post("restoreVersion", "/:id/versions/:versionId/restore", {
      params: { id: Schema.String, versionId: Schema.String },
      success: TxId,
      error: WorkflowErrors,
    }),
    /** A system workflow's draft (or active version, `?against=active`) against its preset. */
    HttpApiEndpoint.get("compare", "/:id/compare", {
      params: WorkflowIdParam,
      query: { against: Schema.optional(Schema.Literals(["draft", "active"])) },
      success: WorkflowComparison,
      error: WorkflowErrors,
    }),
    /** Reset to default: the preset becomes the active version and the draft. */
    HttpApiEndpoint.post("reset", "/:id/reset", {
      params: WorkflowIdParam,
      success: TxId,
      error: WorkflowErrors,
    }),
    HttpApiEndpoint.post("pause", "/:id/pause", {
      params: WorkflowIdParam,
      success: TxId,
      error: WorkflowErrors,
    }),
    /** Starts runs again: a paused, suspended or archived workflow with an active version. */
    HttpApiEndpoint.post("resume", "/:id/resume", {
      params: WorkflowIdParam,
      success: TxId,
      error: WorkflowErrors,
    }),
    HttpApiEndpoint.post("archive", "/:id/archive", {
      params: WorkflowIdParam,
      success: TxId,
      error: WorkflowErrors,
    }),
    HttpApiEndpoint.post("bulk", "/bulk", {
      payload: BulkWorkflowAction,
      success: BulkWorkflowResult,
      error: WorkflowErrors,
    }),
    /** Run now: a manual run of the active version. */
    HttpApiEndpoint.post("run", "/:id/runs", {
      params: WorkflowIdParam,
      payload: RunWorkflow,
      success: WorkflowRunStarted,
      error: WorkflowErrors,
    }),
    /** A preview of the draft: reads are real, writes are recorded as "would do". */
    HttpApiEndpoint.post("preview", "/:id/preview", {
      params: WorkflowIdParam,
      payload: PreviewWorkflow,
      success: WorkflowRunStarted,
      error: WorkflowErrors,
    }),
    HttpApiEndpoint.get("runDetail", "/:id/runs/:runId", {
      params: { id: Schema.String, runId: Schema.String },
      success: WorkflowRunDetail,
      error: WorkflowErrors,
    }),
    /**
     * Stops a run: no new steps or items start; running ones finish. `txid` is the write to await
     * on the run's shape; null when nothing changed (`canceled: false`, the run had ended).
     */
    HttpApiEndpoint.post("cancelRun", "/:id/runs/:runId/cancel", {
      params: { id: Schema.String, runId: Schema.String },
      success: Schema.Struct({ canceled: Schema.Boolean, txid: Schema.NullOr(Schema.Number) }),
      error: WorkflowErrors,
    }),
    /** A record's workflow runs: `company`, `contact`, `deal`, `user` or `field`. */
    HttpApiEndpoint.get("subjectRuns", "/subjects/:kind/:subjectId/runs", {
      params: { kind: Schema.String, subjectId: Schema.String },
      success: Schema.Array(WorkflowSubjectRun),
      error: WorkflowErrors,
    }),
    /** The caller's chat with the `workflows` agent: its session and saved events. */
    HttpApiEndpoint.get("chat", "/:id/chat", {
      params: WorkflowIdParam,
      success: ChatHistory,
      error: WorkflowErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/workflows") {}

export const MailDraftInput = Schema.Struct({
  to: Schema.Array(Schema.String).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  cc: Schema.optional(Schema.Array(Schema.String).check(Schema.isMaxLength(100))),
  subject: Schema.String.check(Schema.isMaxLength(998)),
  text: Schema.String.check(Schema.isMaxLength(200_000)),
  record: Schema.optional(
    Schema.Struct({ kind: Schema.Literals(["company", "contact", "deal"]), id: Schema.String }),
  ),
  replyToId: Schema.optional(Schema.String),
});

export const MailDraftSave = Schema.Struct({
  ...MailDraftInput.fields,
  expectedRevision: Schema.optional(Schema.String),
});

const MailDraftView = Schema.Struct({
  revision: Schema.String,
  id: Schema.String,
  to: Schema.Array(Schema.String),
  cc: Schema.Array(Schema.String),
  subject: Schema.String,
  text: Schema.String,
  status: Schema.String,
  recordKind: Schema.NullOr(Schema.String),
  recordId: Schema.NullOr(Schema.String),
  replyToId: Schema.NullOr(Schema.String),
});

const mailErrors = [Invalid, NoActiveWorkspace, NotFound, UpstreamUnavailable];

export class MailApi extends HttpApiGroup.make("mail")
  .add(
    HttpApiEndpoint.put("setConnection", "/connection", {
      payload: Schema.Struct({ connect: Schema.Boolean }),
      success: Schema.Struct({ ok: Schema.Boolean }),
      error: mailErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("getMessage", "/messages/:id", {
      params: { id: Schema.String },
      success: Schema.Struct({
        text: Schema.NullOr(Schema.String),
        html: Schema.NullOr(Schema.String),
      }),
      error: mailErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("replyDraft", "/activities/:id/reply-draft", {
      params: { id: Schema.String },
      success: Schema.Struct({ id: Schema.String }),
      error: mailErrors,
    }),
  )
  .add(
    HttpApiEndpoint.put("saveDraft", "/drafts/:id", {
      params: { id: Schema.String },
      payload: MailDraftSave,
      success: Schema.Struct({ id: Schema.String, revision: Schema.String }),
      error: mailErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("getDraft", "/drafts/:id", {
      params: { id: Schema.String },
      success: MailDraftView,
      error: mailErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("send", "/drafts/:id/send", {
      query: { revision: Schema.optional(Schema.String) },
      params: { id: Schema.String },
      success: Schema.Struct({
        id: Schema.String,
        gmailMessageId: Schema.String,
        txid: Schema.optional(Schema.Number),
        logged: Schema.optional(Schema.Boolean),
      }),
      error: mailErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/mail") {}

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

// ─── Compliance (spec 11) ─────────────────────────────────────────────────────────────────────
//
// The phase 1 groups. Each needs its handlers in `apps/api` before it joins `CompApi`, so the
// groups are exported on their own until then. Every write runs in `transactWithTxid`, records
// its events in the same transaction and returns the txid. Bodies use the snake_case columns of
// the synced rows; times are ISO strings.

/** Adopting a framework whose row is active already. */
export class AlreadyAdopted extends Schema.TaggedError<AlreadyAdopted>()(
  "AlreadyAdopted",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}

const ComplianceErrors = [NotFound, NoActiveWorkspace, Invalid, Forbidden];

/** An ISO time, or null to clear it. */
const Time = Schema.NullOr(Schema.String);

/** A file sent through the API as base64. PDF, PNG, JPEG, CSV or plain text, at most 50 MB. */
export const ComplianceFile = Schema.Struct({
  filename: Schema.String,
  data: Schema.String.check(Schema.isMaxLength(70_000_000)),
});

/** A stored proof or vendor report, streamed back after a membership check. */
const FileBody = HttpApiSchema.StreamUint8Array({
  contentType: ["application/pdf", "image/png", "image/jpeg", "text/csv", "text/plain"],
});

/** A capture's files and its audit package (ADR 0058). */
const CaptureFileBody = HttpApiSchema.StreamUint8Array({
  contentType: [
    "application/pdf",
    "image/png",
    "application/json",
    "application/timestamp-reply",
    "application/zip",
  ],
});

/** A framework a workspace can adopt (`@comp/compliance/frameworks`). */
export const SupportedFrameworkInfo = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  fdis: Schema.Array(Schema.String),
  scoreUnit: ScoreUnit,
  /** SOC 2 only: the profiles a workspace can put in scope. */
  profiles: Schema.optional(Schema.Array(Soc2Profile)),
});

export const AdoptFramework = Schema.Struct({
  /** A `FRAMEWORKS` key, such as `soc2`. */
  key: Schema.String,
  /** SOC 2 only; `security` is always added. */
  profiles: Schema.optional(Schema.Array(Soc2Profile)),
});

/** The adopted (or restored) framework's id and the write's txid. */
export const FrameworkAdopted = Schema.Struct({ id: Schema.String, txid: Schema.Number });

/** Frameworks (spec 6.6). Owners and admins adopt, archive, order and change profiles. */
export class FrameworksApi extends HttpApiGroup.make("frameworks")
  .add(
    HttpApiEndpoint.get("supported", "/supported", {
      success: Schema.Array(SupportedFrameworkInfo),
      error: ComplianceErrors,
    }),
    /** Adopts a framework, or restores an archived one with the same key. */
    HttpApiEndpoint.post("adopt", "/", {
      payload: AdoptFramework,
      success: FrameworkAdopted,
      error: [...ComplianceErrors, AlreadyAdopted],
    }),
    /** The order of the workspace's frameworks, first to last. */
    HttpApiEndpoint.patch("order", "/order", {
      payload: Schema.Struct({ ids: Schema.Array(Schema.String) }),
      success: TxId,
      error: ComplianceErrors,
    }),
    /** SOC 2 only: the profiles in scope. Recomputes `requirement.scored`. */
    HttpApiEndpoint.patch("updateProfiles", "/:id", {
      params: { id: Schema.String },
      payload: Schema.Struct({ profiles: Schema.Array(Soc2Profile) }),
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.post("archive", "/:id/archive", {
      params: { id: Schema.String },
      success: TxId,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/frameworks") {}

/** The text a control row leaves out of its shape, with the catalog's assessment objectives. */
export const ControlDetail = Schema.Struct({
  id: Schema.String,
  scf_id: Schema.String,
  description: Schema.String,
  question: Schema.NullOr(Schema.String),
  objectives: Schema.Array(Schema.Struct({ id: Schema.String, text: Schema.String })),
});

/** A member's changes to a control. The hub owns every other column. */
export const UpdateControl = Schema.Struct({
  status: Schema.optional(ControlStatus),
  /** Required with `not_applicable`. */
  not_applicable_reason: Patchable,
  owner_user_id: Patchable,
  notes: Patchable,
});

/** The text a requirement row leaves out of its shape. */
export const RequirementDetail = Schema.Struct({
  id: Schema.String,
  code: Schema.String,
  name: Schema.NullOr(Schema.String),
  text: Schema.NullOr(Schema.String),
});

/** Controls and requirements. Any member changes a control's status, owner and notes. */
export class ControlsApi extends HttpApiGroup.make("controls")
  .add(
    HttpApiEndpoint.get("getControl", "/controls/:id", {
      params: { id: Schema.String },
      success: ControlDetail,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.patch("updateControl", "/controls/:id", {
      params: { id: Schema.String },
      payload: UpdateControl,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("getRequirement", "/requirements/:id", {
      params: { id: Schema.String },
      success: RequirementDetail,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication) {}

export const AddProof = Schema.Struct({
  /** Made in the browser: `createId("prf")`. A retry with the same id finds the same proof. */
  id: Schema.String,
  summary: Schema.String.check(Schema.isMaxLength(PROOF_SUMMARY_MAX)),
  /** When the proof was collected; now when left out. */
  collected_at: Schema.optional(Schema.String),
  /** An attestation has no file. */
  file: Schema.optional(ComplianceFile),
  /** A browser capture (ADR 0058) instead of a file: its stamped PDF becomes the proof's file. */
  capture_id: Schema.optional(Schema.String),
});

/** A browser capture's record (ADR 0058). Captures don't sync: the proof sheet reads one here. */
export const CaptureDetail = Schema.Struct({
  id: Schema.String,
  evidence_id: Schema.NullOr(Schema.String),
  /** `chat` or `workflow`. */
  origin_kind: Schema.String,
  origin_id: Schema.NullOr(Schema.String),
  actor_user_id: Schema.NullOr(Schema.String),
  url: Schema.String,
  title: Schema.String,
  /** The browser's clock. */
  captured_at: Schema.String,
  /** Comp AI's clock. */
  received_at: Schema.String,
  sha256: Schema.String,
  stamped_sha256: Schema.String,
  manifest_sha256: Schema.String,
  timestamped: Schema.Boolean,
  timestamp_at: Schema.NullOr(Schema.String),
  tsa_url: Schema.NullOr(Schema.String),
});

export type CaptureDetail = typeof CaptureDetail.Type;

/** The files of a capture: the PNG, the stamped PDF, the manifest and the RFC 3161 answer. */
export const CAPTURE_FILE_PARTS = ["original", "stamped", "manifest", "timestamp"] as const;

export const CapturePart = Schema.Literals(CAPTURE_FILE_PARTS);

/** One check of a capture's files against its record. */
export const CaptureCheck = Schema.Struct({
  check: CapturePart,
  status: Schema.Literals(["pass", "fail", "missing"]),
  detail: Schema.String,
});

export const CaptureVerification = Schema.Struct({
  /** True when no check failed; a missing timestamp is not a failure. */
  ok: Schema.Boolean,
  verified_at: Schema.String,
  checks: Schema.Array(CaptureCheck),
});

export type CaptureVerification = typeof CaptureVerification.Type;

export const UpdateEvidence = Schema.Struct({
  /** Owners and admins: true pauses the hub's proofs and tasks for the item, false resumes them. */
  paused: Schema.optional(Schema.Boolean),
  /** Owners and admins: a reason marks the item not applicable, null makes it applicable. */
  not_applicable_reason: Patchable,
  owner_user_id: Patchable,
});

/** Evidence items and their proofs. Proofs are added or revoked, never edited. */
export class EvidenceApi extends HttpApiGroup.make("evidence")
  .add(
    HttpApiEndpoint.post("addProof", "/evidence/:id/proofs", {
      params: { id: Schema.String },
      payload: AddProof,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.patch("updateEvidence", "/evidence/:id", {
      params: { id: Schema.String },
      payload: UpdateEvidence,
      success: TxId,
      error: ComplianceErrors,
    }),
    /** The member who added it, owners and admins. */
    HttpApiEndpoint.post("revokeProof", "/proofs/:id/revoke", {
      params: { id: Schema.String },
      payload: Schema.Struct({ reason: Schema.String }),
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("proofFile", "/proofs/:id/file", {
      params: { id: Schema.String },
      success: FileBody,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("getCapture", "/evidence-captures/:id", {
      params: { id: Schema.String },
      success: CaptureDetail,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("captureFile", "/evidence-captures/:id/files/:part", {
      params: { id: Schema.String, part: CapturePart },
      success: CaptureFileBody,
      error: ComplianceErrors,
    }),
    /** Re-reads the files and checks every hash and the timestamp token against the record. */
    HttpApiEndpoint.post("verifyCapture", "/evidence-captures/:id/verify", {
      params: { id: Schema.String },
      success: CaptureVerification,
      error: ComplianceErrors,
    }),
    /** The files and a README with the commands that check them, as one zip. */
    HttpApiEndpoint.get("exportCapture", "/evidence-captures/:id/export", {
      params: { id: Schema.String },
      success: CaptureFileBody,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication) {}

const LinkedRecords = {
  control_id: Schema.optional(Text),
  evidence_id: Schema.optional(Text),
  risk_id: Schema.optional(Text),
  person_id: Schema.optional(Text),
  vendor_id: Schema.optional(Text),
  policy_id: Schema.optional(Text),
};

export const CreateTask = Schema.Struct({
  /** `createId("tsk")`. */
  id: Schema.String,
  title: Schema.String,
  description: Schema.optional(Text),
  priority: Schema.optional(TaskPriority),
  assignee_user_id: Schema.optional(Text),
  due_at: Schema.optional(Time),
  ...LinkedRecords,
});

export const UpdateTask = Schema.Struct({
  title: Schema.optional(Schema.String),
  description: Patchable,
  /** A hub task refuses `done` and `canceled`: it closes with its source. */
  status: Schema.optional(TaskStatus),
  priority: Schema.optional(TaskPriority),
  assignee_user_id: Patchable,
  due_at: Schema.optional(Time),
  /** True archives a member task, false restores it. Hub tasks refuse it. */
  archived: Schema.optional(Schema.Boolean),
});

export class TasksApi extends HttpApiGroup.make("tasks")
  .add(
    HttpApiEndpoint.post("create", "/", {
      payload: CreateTask,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.patch("update", "/:id", {
      params: { id: Schema.String },
      payload: UpdateTask,
      success: TxId,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/tasks") {}

export const CreatePerson = Schema.Struct({
  /** `createId("psn")`. */
  id: Schema.String,
  name: Schema.String,
  email: Schema.String,
  title: Schema.optional(Text),
  department: Schema.optional(Text),
  manager_person_id: Schema.optional(Text),
  employment: Schema.optional(Employment),
  status: Schema.optional(PersonStatus),
  started_at: Schema.optional(Time),
});

export const UpdatePerson = Schema.Struct({
  name: Schema.optional(Schema.String),
  email: Schema.optional(Schema.String),
  title: Patchable,
  department: Patchable,
  manager_person_id: Patchable,
  employment: Schema.optional(Employment),
  status: Schema.optional(PersonStatus),
  started_at: Schema.optional(Time),
  left_at: Schema.optional(Time),
  /** Owners and admins: true archives the person, false restores them. */
  archived: Schema.optional(Schema.Boolean),
});

export const RecordPersonCheck = Schema.Struct({
  /** `createId("pck")`; the check of the same person, kind and subject is updated instead. */
  id: Schema.String,
  kind: PersonCheckKind,
  /** A policy version id, course key or device id, or null. */
  subject_id: Schema.optional(Text),
  status: PersonCheckStatus,
  decided_at: Schema.optional(Time),
  valid_until: Schema.optional(Time),
  file: Schema.optional(ComplianceFile),
});

export class PeopleApi extends HttpApiGroup.make("people")
  .add(
    HttpApiEndpoint.post("create", "/", {
      payload: CreatePerson,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.patch("update", "/:id", {
      params: { id: Schema.String },
      payload: UpdatePerson,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.post("recordCheck", "/:id/checks", {
      params: { id: Schema.String },
      payload: RecordPersonCheck,
      success: TxId,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/people") {}

/** A control a policy proves, and the evidence item it proves there. */
export const PolicyControlLink = Schema.Struct({
  control_id: Schema.String,
  evidence_code: Schema.optional(Text),
});

export const CreatePolicy = Schema.Struct({
  /** `createId("pol")`. */
  id: Schema.String,
  name: Schema.String,
  description: Schema.optional(Text),
  owner_user_id: Schema.optional(Text),
  approver_user_id: Schema.optional(Text),
  review_frequency: Schema.optional(ReviewFrequency),
});

export const UpdatePolicy = Schema.Struct({
  classification: Schema.optional(
    Schema.Literals(["public", "internal", "confidential", "restricted"]),
  ),
  audience: Schema.optional(
    Schema.Literals(["everyone", "employees", "employees_and_contractors"]),
  ),
  name: Schema.optional(Schema.String),
  description: Patchable,
  owner_user_id: Patchable,
  approver_user_id: Patchable,
  review_frequency: Schema.optional(ReviewFrequency),
  next_review_at: Schema.optional(Time),
  /** Every control the policy proves; this list replaces the old one. */
  controls: Schema.optional(Schema.Array(PolicyControlLink)),
  /** Owners and admins: true archives the policy. */
  archived: Schema.optional(Schema.Boolean),
});

export const DraftPolicyVersion = Schema.Struct({
  /** `createId("plv")`. */
  id: Schema.String,
  /** Markdown. */
  body: Schema.String.check(Schema.isMaxLength(1_000_000)),
  /**
   * The tool facts the draft's text uses (spec 9.4); publishing copies them to `policy.facts`.
   * Left out, the draft keeps the policy's current facts.
   */
  facts: Schema.optional(PolicyFacts),
  /**
   * A drift draft (`source = drift`): the fact it brings back in line with the tools in use. The
   * `policy-draft` session sends it through `comp__draft_policy_version`.
   */
  drift_fact: Schema.optional(PolicyFact),
});

/** A version with the body its shape leaves out. */
export const PolicyVersionDetail = Schema.Struct({
  id: Schema.String,
  policy_id: Schema.String,
  revision: Schema.Number,
  status: Schema.String,
  source: PolicyVersionSource,
  drift_fact: Schema.NullOr(PolicyFact),
  facts: PolicyFacts,
  body: Schema.String,
});

/** Publishing or declining one draft version. */
export const DecideVersion = Schema.Struct({
  version_id: Schema.String,
  /** Why a draft was declined. */
  reason: Schema.optional(Text),
});

export class PoliciesApi extends HttpApiGroup.make("policies")
  .add(
    HttpApiEndpoint.post("create", "/", {
      payload: CreatePolicy,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.patch("update", "/:id", {
      params: { id: Schema.String },
      payload: UpdatePolicy,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("workingCopy", "/:id/working-copy/:base", {
      params: { id: Schema.String, base: Schema.String },
      success: Schema.Struct({ body: Schema.NullOr(Schema.String), revision: Schema.Int }),
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.put("saveWorkingCopy", "/:id/working-copy/:base", {
      params: { id: Schema.String, base: Schema.String },
      payload: Schema.Struct({
        body: Schema.String.check(Schema.isMaxLength(1_000_000)),
        revision: Schema.Int,
      }),
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.post("draftVersion", "/:id/versions", {
      params: { id: Schema.String },
      payload: DraftPolicyVersion,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("getVersion", "/:id/versions/:versionId", {
      params: { id: Schema.String, versionId: Schema.String },
      success: PolicyVersionDetail,
      error: ComplianceErrors,
    }),
    /** Its approver, owners and admins. */
    HttpApiEndpoint.post("publish", "/:id/publish", {
      params: { id: Schema.String },
      payload: DecideVersion,
      success: TxId,
      error: ComplianceErrors,
    }),
    /**
     * Its approver, owners and admins. Takes the published version back: nobody is asked to sign
     * it, and publishing that version again keeps its signatures.
     */
    HttpApiEndpoint.post("unpublish", "/:id/unpublish", {
      params: { id: Schema.String },
      success: TxId,
      error: ComplianceErrors,
    }),
    /**
     * Its approver, owners and admins. Declining a drift draft emits `policy.declined`, which
     * closes the drift task.
     */
    HttpApiEndpoint.post("decline", "/:id/decline", {
      params: { id: Schema.String },
      payload: DecideVersion,
      success: TxId,
      error: ComplianceErrors,
    }),
    /** The caller acknowledges the published version, as a check on their person. */
    HttpApiEndpoint.post("acknowledge", "/:id/acknowledge", {
      params: { id: Schema.String },
      success: TxId,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/policies") {}

/** A vendor risk score: likelihood times impact, 1 to 25. */
const VendorScore = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 25 }));

export const CreateVendor = Schema.Struct({
  /** `createId("vnd")`. */
  id: Schema.String,
  name: Schema.String,
  domain: Schema.optional(Text),
  criticality: Schema.optional(VendorCriticality),
  owner_user_id: Schema.optional(Text),
  data_shared: Schema.optional(Schema.Array(Schema.String)),
  is_subprocessor: Schema.optional(Schema.Boolean),
});

export const UpdateVendor = Schema.Struct({
  name: Schema.optional(Schema.String),
  domain: Patchable,
  criticality: Schema.optional(VendorCriticality),
  /** `archived` through `archived` below. */
  status: Schema.optional(VendorStatus),
  owner_user_id: Patchable,
  data_shared: Schema.optional(Schema.Array(Schema.String)),
  is_subprocessor: Schema.optional(Schema.Boolean),
  inherent_score: Schema.optional(Schema.NullOr(VendorScore)),
  residual_score: Schema.optional(Schema.NullOr(VendorScore)),
  review_due_at: Schema.optional(Time),
  /** Owners and admins: true archives the vendor. */
  archived: Schema.optional(Schema.Boolean),
});

export const UploadVendorDocument = Schema.Struct({
  /** `createId("vdc")`. */
  id: Schema.String,
  kind: VendorDocumentKind,
  file: ComplianceFile,
});

export class VendorsApi extends HttpApiGroup.make("vendors")
  .add(
    HttpApiEndpoint.post("create", "/vendors", {
      payload: CreateVendor,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.patch("update", "/vendors/:id", {
      params: { id: Schema.String },
      payload: UpdateVendor,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.post("uploadDocument", "/vendors/:id/documents", {
      params: { id: Schema.String },
      payload: UploadVendorDocument,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("documentFile", "/vendor-documents/:id/file", {
      params: { id: Schema.String },
      success: FileBody,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.patch("decideRequirement", "/vendor-requirements/:id", {
      params: { id: Schema.String },
      payload: Schema.Struct({ status: VendorRequirementStatus }),
      success: TxId,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication) {}

const RiskScores = {
  inherent_likelihood: Schema.optional(Schema.NullOr(ScoreLevel)),
  inherent_impact: Schema.optional(Schema.NullOr(ScoreLevel)),
  residual_likelihood: Schema.optional(Schema.NullOr(ScoreLevel)),
  residual_impact: Schema.optional(Schema.NullOr(ScoreLevel)),
};

export const CreateRisk = Schema.Struct({
  /** `createId("rsk")`. */
  id: Schema.String,
  title: Schema.String,
  description: Schema.optional(Text),
  category: Schema.optional(Text),
  /** An SCF risk, such as `R-AC-4`. */
  scf_risk_id: Schema.optional(Text),
  owner_user_id: Schema.optional(Text),
  treatment: Schema.optional(RiskTreatment),
  treatment_note: Schema.optional(Text),
  review_due_at: Schema.optional(Time),
  /** The controls it threatens, as member links. */
  control_ids: Schema.optional(Schema.Array(Schema.String)),
  ...RiskScores,
});

export const UpdateRisk = Schema.Struct({
  title: Schema.optional(Schema.String),
  description: Patchable,
  category: Patchable,
  scf_risk_id: Patchable,
  owner_user_id: Patchable,
  treatment: Schema.optional(RiskTreatment),
  treatment_note: Patchable,
  status: Schema.optional(RiskStatus),
  review_due_at: Schema.optional(Time),
  /** Every member link; this list replaces the old member links. Hub links stay. */
  control_ids: Schema.optional(Schema.Array(Schema.String)),
  /** Owners and admins: true archives the risk. */
  archived: Schema.optional(Schema.Boolean),
  ...RiskScores,
});

export const AcceptRisk = Schema.Struct({
  /** `createId("rac")`. */
  id: Schema.String,
  note: Schema.optional(Text),
  residual_likelihood: ScoreLevel,
  residual_impact: ScoreLevel,
  /** Required, and at most 365 days from now. */
  expires_at: Schema.String,
});

/** Risks and risk acceptances. Owners and admins accept and revoke. */
export class RisksApi extends HttpApiGroup.make("risks")
  .add(
    HttpApiEndpoint.post("create", "/risks", {
      payload: CreateRisk,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.patch("update", "/risks/:id", {
      params: { id: Schema.String },
      payload: UpdateRisk,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.post("accept", "/risks/:id/acceptances", {
      params: { id: Schema.String },
      payload: AcceptRisk,
      success: TxId,
      error: ComplianceErrors,
    }),
    /** Takes effect at once: `risk_acceptance.expired` follows the revoke. */
    HttpApiEndpoint.post("revokeAcceptance", "/risk-acceptances/:id/revoke", {
      params: { id: Schema.String },
      success: TxId,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication) {}

/** The phase 1 compliance groups, in the order they join `CompApi`. */
export const COMPLIANCE_GROUPS = [
  FrameworksApi,
  ControlsApi,
  EvidenceApi,
  TasksApi,
  PeopleApi,
  PoliciesApi,
  VendorsApi,
  RisksApi,
] as const;

// Electric shapes of the compliance tables (spec 5.5). Each takes `?workspace=<active workspace
// id>` plus Electric's protocol params, as the CRM shapes do. Text that a shape leaves out loads
// through the API: `GET /api/controls/:id`, `GET /api/requirements/:id` and
// `GET /api/policies/:id/versions/:versionId`.

export const FRAMEWORKS_SYNC_PATH = "/api/shapes/frameworks";

/** Without `text`. */
export const REQUIREMENTS_SYNC_PATH = "/api/shapes/requirements";

export const REQUIREMENT_CONTROLS_SYNC_PATH = "/api/shapes/requirement-controls";

/** Without `description` and `question`. */
export const CONTROLS_SYNC_PATH = "/api/shapes/controls";

/** Without `description`. */
export const EVIDENCE_SYNC_PATH = "/api/shapes/evidence";

/** Which controls each evidence item serves. */
export const EVIDENCE_CONTROLS_SYNC_PATH = "/api/shapes/evidence-controls";

/** Without `details` and `file_key`. */
export const EVIDENCE_PROOFS_SYNC_PATH = "/api/shapes/evidence-proofs";

/** Without `proof_details`. */
export const CONTROL_SIGNALS_SYNC_PATH = "/api/shapes/control-signals";

export const TASKS_SYNC_PATH = "/api/shapes/tasks";

export const PEOPLE_SYNC_PATH = "/api/shapes/people";

/** Without `details` and `file_key`. */
export const PERSON_CHECKS_SYNC_PATH = "/api/shapes/person-checks";

export const POLICIES_SYNC_PATH = "/api/shapes/policies";

/** Without `body`. */
export const POLICY_WORKING_COPY_SYNC_PATH = "/api/shapes/policy-working-copy";
export const POLICY_VERSIONS_SYNC_PATH = "/api/shapes/policy-versions";

/** Which controls each policy proves. */
export const POLICY_CONTROLS_SYNC_PATH = "/api/shapes/policy-controls";

export const VENDORS_SYNC_PATH = "/api/shapes/vendors";

/** Without `file_key`, `sha256` and `extracted`. */
export const VENDOR_DOCUMENTS_SYNC_PATH = "/api/shapes/vendor-documents";

export const VENDOR_REQUIREMENTS_SYNC_PATH = "/api/shapes/vendor-requirements";

export const RISKS_SYNC_PATH = "/api/shapes/risks";

export const RISK_CONTROLS_SYNC_PATH = "/api/shapes/risk-controls";

export const RISK_ACCEPTANCES_SYNC_PATH = "/api/shapes/risk-acceptances";

export const FRAMEWORK_SCORE_DAYS_SYNC_PATH = "/api/shapes/framework-score-days";

// ─── Connections, scans, findings, links and reports (spec 9.1, 9.3, 11) ─────────────────────

/** One workspace or personal connection, as the shape syncs it. Credentials never leave the API. */
export const ConnectionInfo = Schema.Struct({
  id: Schema.String,
  workspace_id: Schema.String,
  vendor_id: Schema.String,
  /** A catalog id, or `custom:<connectorId>`. */
  integration: Schema.String,
  /** Null for a workspace connection. */
  user_id: Schema.NullOr(Schema.String),
  /** The tool prefix: the integration id, or `<integration>-<n>` for a second account. */
  key: Schema.String,
  /** The upstream account, such as the AWS account id; empty when there is none. */
  account_key: Schema.String,
  access: ConnectionAccess,
  status: ConnectionStatus,
  last_error: Schema.NullOr(Schema.String),
  scan_interval_minutes: Schema.NullOr(Schema.Number),
  next_scan_at: Time,
  last_scan_at: Time,
  connected_by_id: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String,
});

export type ConnectionInfo = typeof ConnectionInfo.Type;

export const StartConnection = Schema.Struct({
  /** Read when left out. Capped later by the connection's `access`. */
  access: Schema.optional(ConnectionAccess),
  /** Reconnect this connection instead of adding one. */
  connection_id: Schema.optional(Schema.String),
});

/** Connect from Personal settings: finds or adds the vendor of the integration (spec 9.1.2). */
export const StartPersonalConnection = Schema.Struct({
  integration: Schema.String,
  access: Schema.optional(ConnectionAccess),
});

/**
 * What a connect starts, by the entry's connect method. `connection_id` is the id the connection
 * has after `complete` (a new `cnx_` id, or the one being reconnected).
 */
export const ConnectionStart = Schema.Union([
  /** `mcp-oauth` and `oauth`: send the browser to `url`; the callback saves the connection. */
  Schema.Struct({
    kind: Schema.Literal("redirect"),
    connection_id: Schema.String,
    url: Schema.String,
  }),
  /**
   * `aws-role`: the member creates the role with the CloudFormation quick-create link or the
   * CloudShell script, then pastes its ARN into `complete`. The external id lives in the API.
   */
  Schema.Struct({
    kind: Schema.Literal("aws-role"),
    connection_id: Schema.String,
    role_name: Schema.String,
    cloudformation_url: Schema.String,
    cloudshell_script: Schema.String,
    /** When the pending connect expires (1 hour). */
    expires_at: Schema.String,
  }),
  /** `api-key`: the fields to send to `complete`. */
  Schema.Struct({
    kind: Schema.Literal("api-key"),
    connection_id: Schema.String,
    fields: Schema.Array(
      Schema.Struct({ key: Schema.String, label: Schema.String, secret: Schema.Boolean }),
    ),
    expires_at: Schema.String,
  }),
]);

export type ConnectionStart = typeof ConnectionStart.Type;

/** Finishes an `aws-role` or `api-key` connect. The API checks it with one read call first. */
export const CompleteConnection = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("aws-role"), role_arn: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("api-key"),
    values: Schema.Record(Schema.String, Schema.String),
  }),
]);

export type CompleteConnection = typeof CompleteConnection.Type;

/** The saved connection and the write's txid. */
export const ConnectionSaved = Schema.Struct({ connection_id: Schema.String, txid: Schema.Number });

export const UpdateConnection = Schema.Struct({
  /** Owners and admins for a workspace connection; the member for a personal one. */
  access: Schema.optional(ConnectionAccess),
  /** Owners and admins: 60 to 43,200 minutes. Only for an entry with `scan`. */
  scan_interval_minutes: Schema.optional(Schema.Int),
  /** Owners and admins: true pauses a workspace connection (no tools, no scheduled scans). */
  paused: Schema.optional(Schema.Boolean),
});

/** A scan just queued, or the active scan of the connection when one runs (`active`). */
export const ScanStarted = Schema.Struct({
  scan_id: Schema.String,
  active: Schema.Boolean,
  txid: Schema.Number,
});

/** Connections of vendors (spec 9.1.3). */
/** Whether a member linked their Slack user (spec 9.1.1); `slack_member` never syncs. */
export const SlackLinkStatus = Schema.Struct({ linked: Schema.Boolean });

export type SlackLinkStatus = typeof SlackLinkStatus.Type;

export class ConnectionsApi extends HttpApiGroup.make("connections")
  .add(
    /** The workspace's connections and the caller's own personal ones. */
    HttpApiEndpoint.get("list", "/connections", {
      success: Schema.Array(ConnectionInfo),
      error: ComplianceErrors,
    }),
    /** The apps this workspace can connect: the built-in catalog plus its custom connectors. */
    HttpApiEndpoint.get("catalog", "/connections/catalog", {
      success: Schema.Array(CatalogEntry),
      error: ComplianceErrors,
    }),
    /** Owners and admins: adds a remote MCP server by URL. It must offer MCP OAuth. */
    HttpApiEndpoint.post("addCustom", "/connections/custom", {
      payload: Schema.Struct({
        name: Schema.String,
        url: Schema.String,
        audience: Schema.optional(IntegrationAudience),
      }),
      success: TxId,
      error: [...ComplianceErrors, UpstreamUnavailable],
    }),
    /** Owners and admins: removes a custom connector and every connection to it. */
    HttpApiEndpoint.delete("removeCustom", "/connections/custom/:id", {
      params: { id: Schema.String },
      success: TxId,
      error: ComplianceErrors,
    }),
    /** Each catalog app's logo in our storage (context.dev, else its favicon), by app id. */
    HttpApiEndpoint.get("logos", "/connections/logos", {
      success: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
      error: ComplianceErrors,
    }),
    /**
     * Starts a connect of the vendor's integration. Owners and admins for a workspace entry; any
     * member for their own personal connection.
     */
    HttpApiEndpoint.post("start", "/vendors/:id/connect", {
      params: { id: Schema.String },
      payload: StartConnection,
      success: ConnectionStart,
      error: [...ComplianceErrors, UpstreamUnavailable],
    }),
    /** The same start from Personal settings → Connections. */
    HttpApiEndpoint.post("startPersonal", "/connections", {
      payload: StartPersonalConnection,
      success: ConnectionStart,
      error: [...ComplianceErrors, UpstreamUnavailable],
    }),
    /** The role ARN or the keys. Saves the connection, emits `vendor.connected`. */
    HttpApiEndpoint.post("complete", "/connections/:id/complete", {
      params: { id: Schema.String },
      payload: CompleteConnection,
      success: ConnectionSaved,
      error: [...ComplianceErrors, UpstreamUnavailable],
    }),
    HttpApiEndpoint.patch("update", "/connections/:id", {
      params: { id: Schema.String },
      payload: UpdateConnection,
      success: TxId,
      error: ComplianceErrors,
    }),
    /** Deletes the connection and its credentials; its findings stay. */
    HttpApiEndpoint.delete("disconnect", "/connections/:id", {
      params: { id: Schema.String },
      success: TxId,
      error: ComplianceErrors,
    }),
    /** Any member: a read-only scan now, or the scan that already runs. */
    HttpApiEndpoint.post("scan", "/connections/:id/scan", {
      params: { id: Schema.String },
      success: ScanStarted,
      error: ComplianceErrors,
    }),
    /** Whether the caller linked their own Slack user in the active workspace (`slack_member`). */
    HttpApiEndpoint.get("slackLink", "/slack/link", {
      success: SlackLinkStatus,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication) {}

/** A high or critical finding sent to `wont_fix` without a risk acceptance. */
export class AcceptanceRequired extends Schema.TaggedError<AcceptanceRequired>()(
  "AcceptanceRequired",
  { message: Schema.String },
  { httpApiStatus: 422 },
) {}

/** A vendor finding as the shape syncs it (without `details`). */
export const VendorFindingInfo = Schema.Struct({
  id: Schema.String,
  workspace_id: Schema.String,
  vendor_id: Schema.String,
  connection_id: Schema.NullOr(Schema.String),
  fingerprint: Schema.String,
  provider: Schema.String,
  account_key: Schema.String,
  region: Schema.String,
  check_id: Schema.String,
  check_title: Schema.String,
  service: Schema.NullOr(Schema.String),
  resource_id: Schema.String,
  resource_kind: Schema.NullOr(Schema.String),
  severity: Severity,
  status: FindingStatus,
  resolved_by: Schema.NullOr(FindingResolvedBy),
  suppressed: Schema.Boolean,
  suppression_reason: Schema.NullOr(Schema.String),
  verified_absent: Schema.Boolean,
  verified_at: Time,
  verified_scan_id: Schema.NullOr(Schema.String),
  fix_applied_at: Time,
  first_found_at: Schema.String,
  last_seen_at: Schema.String,
  last_scan_id: Schema.NullOr(Schema.String),
  risk_id: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String,
});

export type VendorFindingInfo = typeof VendorFindingInfo.Type;

/** A control link of a source, from `source_control_link`. */
export const ControlLinkInfo = Schema.Struct({
  scf_control_id: Schema.String,
  linked_by: LinkedBy,
  confidence: Schema.NullOr(Schema.Number),
  evidence_code: Schema.NullOr(Schema.String),
  removed_at: Time,
});

/** A finding with what its row leaves out of the shape: the Prowler result and its links. */
export const VendorFindingDetail = Schema.Struct({
  ...VendorFindingInfo.fields,
  details: Schema.NullOr(Schema.Unknown),
  links: Schema.Array(ControlLinkInfo),
});

export const ListVendorFindings = Schema.Struct({
  vendor_id: Schema.optional(Schema.String),
  severity: Schema.optional(Severity),
  status: Schema.optional(FindingStatus),
  /** An SCF control id, such as `IAC-02`: findings linked to it. */
  control: Schema.optional(Schema.String),
});

/** Owners and admins: the acceptance that `wont_fix` on a high or critical finding needs. */
export const FindingAcceptance = Schema.Struct({
  /** `createId("rac")`. */
  id: Schema.String,
  note: Schema.optional(Text),
  residual_likelihood: ScoreLevel,
  residual_impact: ScoreLevel,
  /** Required, and at most 365 days from now. */
  expires_at: Schema.String,
});

export const SetFindingStatus = Schema.Struct({
  status: FindingStatus,
  /** Required with `wont_fix` on a high or critical finding (`AcceptanceRequired`). */
  acceptance: Schema.optional(FindingAcceptance),
});

/** Findings of vendor scans (spec 9.1.6). */
export class VendorFindingsApi extends HttpApiGroup.make("vendorFindings")
  .add(
    HttpApiEndpoint.get("list", "/vendor-findings", {
      query: ListVendorFindings,
      success: Schema.Array(VendorFindingInfo),
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("get", "/vendor-findings/:id", {
      params: { id: Schema.String },
      success: VendorFindingDetail,
      error: ComplianceErrors,
    }),
    /**
     * Any member sets a status; `wont_fix` on a high or critical finding needs `acceptance`,
     * which only owners and admins may send.
     */
    HttpApiEndpoint.patch("setStatus", "/vendor-findings/:id", {
      params: { id: Schema.String },
      payload: SetFindingStatus,
      success: TxId,
      error: [...ComplianceErrors, AcceptanceRequired],
    }),
  )
  .middleware(Authentication) {}

/** One link a member keeps on a source: the SCF control and the evidence item a fix proves. */
export const ControlLinkInput = Schema.Struct({
  scf_control_id: Schema.String,
  evidence_code: Schema.optional(Schema.NullOr(Schema.String)),
});

/**
 * A member's edit of a source's control links. `links` replaces the source's active links: a
 * control left out is removed (`removed_at`, so Jev never adds it again), a new one is added as a
 * member link, and a member link wins over Jev's.
 */
export const UpdateControlLinks = Schema.Struct({
  source_kind: LinkSourceKind,
  source_id: Schema.String,
  links: Schema.Array(ControlLinkInput).check(Schema.isMaxLength(20)),
});

/** Any member edits a source's control links (`Controls.updateLinks`, spec 9.1.6). */
export class ControlLinksApi extends HttpApiGroup.make("controlLinks")
  .add(
    HttpApiEndpoint.patch("update", "/control-links", {
      payload: UpdateControlLinks,
      success: TxId,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication) {}

/** What a member sets on a vendor report. A value a member typed stays over the report read's. */
export const UpdateVendorDocument = Schema.Struct({
  scope_covers_service: Schema.optional(ScopeCoversService),
});

/**
 * Vendor reports (spec 9.3). Upload (`POST /api/vendors/:id/documents`) and requirement decisions
 * (`PATCH /api/vendor-requirements/:id`) are in `VendorsApi`.
 */
export class VendorDocumentsApi extends HttpApiGroup.make("vendorDocuments")
  .add(
    HttpApiEndpoint.patch("update", "/vendor-documents/:id", {
      params: { id: Schema.String },
      payload: UpdateVendorDocument,
      success: TxId,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication) {}

/** A vendor scan as the shape syncs it. */
export const VendorScanInfo = Schema.Struct({
  id: Schema.String,
  workspace_id: Schema.String,
  vendor_id: Schema.String,
  connection_id: Schema.NullOr(Schema.String),
  trigger: ScanTrigger,
  status: ScanStatus,
  coverage: Schema.NullOr(ScanCoverage),
  found: Schema.Number,
  reopened: Schema.Number,
  fixed: Schema.Number,
  leased_until: Time,
  error_code: Schema.NullOr(ScanErrorCode),
  error: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  started_at: Time,
  finished_at: Time,
});

export type VendorScanInfo = typeof VendorScanInfo.Type;

/** The vendor integration groups (spec 9.1, 9.3). */
export const VENDOR_INTEGRATION_GROUPS = [
  ConnectionsApi,
  VendorFindingsApi,
  ControlLinksApi,
  VendorDocumentsApi,
] as const;

// Vendor integration shapes (spec 5.5). `CONNECTIONS_SYNC_PATH` (above) syncs the workspace's
// connections and the caller's own personal ones, without `credentials`.

/** A source's control links (vendor findings and vendor requirements). */
export const SOURCE_CONTROL_LINKS_SYNC_PATH = "/api/shapes/source-control-links";

export const VENDOR_SCANS_SYNC_PATH = "/api/shapes/vendor-scans";

/** Without `details`. */
export const VENDOR_FINDINGS_SYNC_PATH = "/api/shapes/vendor-findings";

// ─── Pentests (phase 3, spec 9.2, 11) ───────────────────────────────────────────────────────

/** A pentest run as the shape syncs it (without the runner's sandbox and the report's key). */
export const PentestRunInfo = Schema.Struct({
  id: Schema.String,
  workspace_id: Schema.String,
  /** The app's address: `https://host[:port]`, lowercase, without a path. */
  target: Schema.String,
  trigger: PentestRunTrigger,
  retest_of_finding_id: Schema.NullOr(Schema.String),
  status: PentestRunStatus,
  requested_by_id: Schema.NullOr(Schema.String),
  current_step: Schema.NullOr(Schema.String),
  critical: Schema.Number,
  high: Schema.Number,
  medium: Schema.Number,
  low: Schema.Number,
  info: Schema.Number,
  leased_until: Time,
  cancel_requested_at: Time,
  error_code: Schema.NullOr(PentestErrorCode),
  error: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  started_at: Time,
  finished_at: Time,
  updated_at: Schema.String,
});

export type PentestRunInfo = typeof PentestRunInfo.Type;

/** A pentest finding as the shape syncs it (without `reproduction` and `details`). */
export const PentestFindingInfo = Schema.Struct({
  id: Schema.String,
  workspace_id: Schema.String,
  target: Schema.String,
  fingerprint: Schema.String,
  first_run_id: Schema.String,
  last_run_id: Schema.String,
  title: Schema.String,
  severity: Severity,
  status: PentestFindingStatus,
  resolved_by: Schema.NullOr(PentestResolvedBy),
  resolved_by_run_id: Schema.NullOr(Schema.String),
  resolved_at: Time,
  cvss: Schema.NullOr(Schema.Number),
  cwe: Schema.NullOr(Schema.String),
  endpoint: Schema.NullOr(Schema.String),
  method: Schema.NullOr(Schema.String),
  summary: Schema.String,
  impact: Schema.NullOr(Schema.String),
  remediation: Schema.NullOr(Schema.String),
  risk_id: Schema.NullOr(Schema.String),
  first_seen_at: Schema.String,
  last_seen_at: Schema.String,
  created_at: Schema.String,
  updated_at: Schema.String,
});

export type PentestFindingInfo = typeof PentestFindingInfo.Type;

/** A finding with what its row leaves out of the shape: the proof of concept, the runner's record and its links. */
export const PentestFindingDetail = Schema.Struct({
  ...PentestFindingInfo.fields,
  reproduction: Schema.NullOr(Schema.String),
  details: Schema.NullOr(Schema.Unknown),
  links: Schema.Array(ControlLinkInfo),
});

export const ListPentestRuns = Schema.Struct({
  target: Schema.optional(Schema.String),
  status: Schema.optional(PentestRunStatus),
});

export const ListPentestFindings = Schema.Struct({
  target: Schema.optional(Schema.String),
  /** The findings a run found or saw again. */
  run_id: Schema.optional(Schema.String),
  severity: Schema.optional(Severity),
  status: Schema.optional(PentestFindingStatus),
  /** An SCF control id, such as `VPM-06`: findings linked to it. */
  control: Schema.optional(Schema.String),
});

/**
 * Starts a run against one app. The target must be an `https` address on the workspace's own
 * domain (`Invalid` otherwise).
 */
export const StartPentest = Schema.Struct({
  /** `createId("ptr")`. */
  id: Schema.String,
  target: Schema.String.check(Schema.isMaxLength(300)),
});

/** Starts a retest of one open or accepted finding, on its app. */
export const RetestPentestFinding = Schema.Struct({
  /** `createId("ptr")`. */
  id: Schema.String,
});

/** A run just queued, or the workspace's unfinished run when one exists (`active`). */
export const PentestStarted = Schema.Struct({
  run_id: Schema.String,
  active: Schema.Boolean,
  txid: Schema.Number,
});

export const SetPentestFindingStatus = Schema.Struct({
  /** `open` or `accepted`; only a retest or a rerun resolves a finding. */
  status: PentestFindingMemberStatus,
  /** Required with `accepted` on a high or critical finding (`AcceptanceRequired`). */
  acceptance: Schema.optional(FindingAcceptance),
});

/**
 * Pentests and retests (spec 9.2). Any member lists runs and findings and reads reports; owners
 * and admins start and cancel runs and retests. Any member sets a finding's status; `accepted` on
 * a high or critical finding needs `acceptance`, which only owners and admins may send.
 */
export class PentestsApi extends HttpApiGroup.make("pentests")
  .add(
    HttpApiEndpoint.get("listRuns", "/pentest-runs", {
      query: ListPentestRuns,
      success: Schema.Array(PentestRunInfo),
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("getRun", "/pentest-runs/:id", {
      params: { id: Schema.String },
      success: PentestRunInfo,
      error: ComplianceErrors,
    }),
    /** Queues a run, or returns the workspace's unfinished run. Emits nothing until it ends. */
    HttpApiEndpoint.post("startRun", "/pentest-runs", {
      payload: StartPentest,
      success: PentestStarted,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.post("cancelRun", "/pentest-runs/:id/cancel", {
      params: { id: Schema.String },
      success: TxId,
      error: ComplianceErrors,
    }),
    /** A completed run's report, streamed after a membership check (`no-store` attachment). */
    HttpApiEndpoint.get("report", "/pentest-runs/:id/report", {
      params: { id: Schema.String },
      success: FileBody,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("listFindings", "/pentest-findings", {
      query: ListPentestFindings,
      success: Schema.Array(PentestFindingInfo),
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("getFinding", "/pentest-findings/:id", {
      params: { id: Schema.String },
      success: PentestFindingDetail,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.patch("setFindingStatus", "/pentest-findings/:id", {
      params: { id: Schema.String },
      payload: SetPentestFindingStatus,
      success: TxId,
      error: [...ComplianceErrors, AcceptanceRequired],
    }),
    HttpApiEndpoint.post("retest", "/pentest-findings/:id/retest", {
      params: { id: Schema.String },
      payload: RetestPentestFinding,
      success: PentestStarted,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication) {}

// Pentest shapes (spec 5.5).

/** Without `sandbox_id` and `report_file_key`. */
export const PENTEST_RUNS_SYNC_PATH = "/api/shapes/pentest-runs";

/** Without `reproduction` and `details`. */
export const PENTEST_FINDINGS_SYNC_PATH = "/api/shapes/pentest-findings";

// ─── Devices (phase 4, spec 9.6, 11) ─────────────────────────────────────────────────────────
//
// A member's desktop app enrols their computer (ADR 0056): main sends the window a PKCE challenge,
// the window asks for an enrolment code with its session (`POST /api/devices/enrolments`) and
// hands it back, and main trades code and verifier for the device's own token
// (`POST /api/device-agent/enrolments`). From then on the app checks in with that token as a
// bearer credential (`DeviceAgentAuthentication`), never with a session.

/** PostgreSQL text cannot hold a NUL byte: refuse it as `Invalid`, not a failed write. */
const NO_NUL = /^[^\0]*$/;

/** Text the agent reports: trimmed by the agent, 1 to `max` characters, no NUL. */
const agentText = (max: number) =>
  Schema.String.check(Schema.isBetweenLength(1, max), Schema.isPattern(NO_NUL));

/** A device as the shape syncs it, without its token hashes and check details. */
export const DeviceInfo = Schema.Struct({
  id: Schema.String,
  workspace_id: Schema.String,
  person_id: Schema.String,
  device_key: Schema.String,
  name: Schema.String,
  hostname: Schema.String,
  platform: DevicePlatform,
  os_version: Schema.String,
  hardware_model: Schema.NullOr(Schema.String),
  serial_number: Schema.NullOr(Schema.String),
  agent_version: Schema.NullOr(Schema.String),
  status: DeviceCheckStatus,
  checks: DeviceChecks,
  last_run_id: Schema.NullOr(Schema.String),
  last_check_in_at: Time,
  token_issued_at: Time,
  previous_token_expires_at: Time,
  removed_at: Time,
  removed_by_id: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String,
});

export type DeviceInfo = typeof DeviceInfo.Type;

export const ListDevices = Schema.Struct({
  person_id: Schema.optional(Schema.String),
  status: Schema.optional(DeviceCheckStatus),
  /** `true` includes removed devices. */
  removed: Schema.optional(Schema.Literals(["true", "false"])),
});

/** An S256 PKCE challenge: 43 base64url characters. */
export const StartDeviceEnrolment = Schema.Struct({
  code_challenge: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/)),
});

/** A one-time enrolment code for the caller's own person, which the desktop window hands to main. */
export const DeviceEnrolment = Schema.Struct({
  /** `de1_…`; works once, for `DEVICE_ENROLMENT_TTL_SECONDS`. */
  code: Schema.String,
  expires_at: Schema.String,
  /** The session's active workspace when the code was minted: the window checks it is its own. */
  workspace: Schema.Struct({ id: Schema.String, name: Schema.String }),
});

/**
 * Devices (spec 9.6). Any member lists devices and enrols one for themselves (`NotFound` when
 * they have no person row). The device's person, owners and admins remove one: the row stays,
 * its token ends, and `device.removed` follows.
 */
export class DevicesApi extends HttpApiGroup.make("devices")
  .add(
    HttpApiEndpoint.get("list", "/", {
      query: ListDevices,
      success: Schema.Array(DeviceInfo),
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.post("startEnrolment", "/enrolments", {
      payload: StartDeviceEnrolment,
      success: DeviceEnrolment,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.post("remove", "/:id/remove", {
      params: { id: Schema.String },
      success: TxId,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/devices") {}

/** The device a valid agent token names, after its workspace membership was checked. */
export class CurrentDevice extends Context.Service<
  CurrentDevice,
  {
    readonly deviceId: string;
    readonly workspaceId: string;
    readonly personId: string;
    /** The token is the one a rotation replaced: the check-in hands out a new one again. */
    readonly viaPreviousToken: boolean;
  }
>()("@comp/core/api/CurrentDevice") {}

/**
 * Resolves the agent's `Authorization: Bearer da1_…` token into `CurrentDevice`, or fails with
 * 401: an unknown, rotated-out, or removed device's token, or one whose person left the
 * workspace.
 */
export class DeviceAgentAuthentication extends HttpApiMiddleware.Service<
  DeviceAgentAuthentication,
  { provides: CurrentDevice; requires: never }
>()("@comp/core/api/DeviceAgentAuthentication", { error: Unauthorized }) {}

/** The facts the agent reports when it enrols. A Mac must send its hardware UUID as `device_key`. */
export const DeviceFacts = Schema.Struct({
  /** The hardware UUID on macOS; the platform's stable hardware id elsewhere. */
  device_key: agentText(255),
  name: agentText(200),
  hostname: agentText(255),
  platform: DevicePlatform,
  os_version: agentText(255),
  hardware_model: Schema.optional(agentText(200)),
  serial_number: Schema.optional(agentText(200)),
  agent_version: agentText(100),
});

export type DeviceFacts = typeof DeviceFacts.Type;

export const EnrolDevice = Schema.Struct({
  code: Schema.String.check(Schema.isBetweenLength(1, 2048)),
  /** The PKCE verifier: 43 to 128 characters of its alphabet. */
  code_verifier: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9\-._~]{43,128}$/)),
  device: DeviceFacts,
});

/** The agent's token, shown once; the API keeps only its hash. */
export const DeviceEnrolled = Schema.Struct({
  token: Schema.String,
  device_id: Schema.String,
  /** The checks the API expects on every check-in from this device. */
  expected_checks: Schema.Array(DeviceCheckKind),
  /** The workspace the device reports to: the app keeps the token only for that workspace. */
  workspace: Schema.Struct({ id: Schema.String, name: Schema.String }),
  person: Schema.Struct({ name: Schema.String }),
});

/** What a check read: the evidence its verdict rests on, such as `fdesetup status`. */
export const DeviceCheckEvidence = Schema.Struct({
  command: agentText(100),
  exit_code: Schema.NullOr(Schema.Int),
  stdout: Schema.String.check(Schema.isMaxLength(2000), Schema.isPattern(NO_NUL)),
  stderr: Schema.optional(Schema.String.check(Schema.isMaxLength(1000), Schema.isPattern(NO_NUL))),
  duration_ms: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 600_000 })),
});

/** One check the agent ran. The API confirms the status against the evidence. */
export const DeviceCheckClaim = Schema.Struct({
  kind: DeviceReportableCheckKind,
  status: DeviceCheckStatus,
  observed_at: Schema.String,
  evidence: DeviceCheckEvidence,
  reason: Schema.optional(DeviceAgentReason),
});

export type DeviceCheckClaim = typeof DeviceCheckClaim.Type;

export const DeviceCheckIn = Schema.Struct({
  /** The agent's id for this run (a UUID): a retried check-in records nothing new. */
  run_id: Schema.String.check(Schema.isUUID()),
  agent_version: agentText(100),
  os_version: Schema.optional(agentText(255)),
  /** Each kind at most once. */
  checks: Schema.Array(DeviceCheckClaim).check(
    Schema.isMaxLength(DEVICE_REPORTABLE_CHECK_KINDS.length),
    Schema.makeFilter(
      (checks: ReadonlyArray<DeviceCheckClaim>) =>
        new Set(checks.map((check) => check.kind)).size === checks.length ||
        "A check-in may report each check once.",
    ),
  ),
});

export type DeviceCheckIn = typeof DeviceCheckIn.Type;

/** One stored check as the agent sees it back. */
export const DeviceCheckOutcome = Schema.Struct({
  kind: DeviceCheckKind,
  ...DeviceCheckResult.fields,
});

/**
 * A scheduled capture for this computer's member to run in their desktop app (ADR 0058): a
 * sign-in whose site binds its session to the device that signed in.
 */
export const DesktopCaptureJob = Schema.Struct({
  id: Schema.String,
  url: Schema.String,
  /** The sign-in's sites: the page must stay on them. */
  sites: Schema.Array(Schema.String),
  expect_text: Schema.NullOr(Schema.String),
  account: Schema.NullOr(Schema.String),
  full_page: Schema.Boolean,
  /** The sign-in it uses, so the app can ask its owner to sign in again (ADR 0061). */
  signin_id: Schema.optional(Schema.String),
  signin_label: Schema.optional(Schema.String),
});

export type DesktopCaptureJob = typeof DesktopCaptureJob.Type;

/**
 * The API's answer to a desktop capture result. `retry` keeps the job queued; its `reason` says
 * why: the page needs a sign-in (`signin`, the app asks its person to sign in) or the agent
 * could not judge it yet (`judge`).
 */
export const DesktopCaptureAnswer = Schema.Struct({
  status: Schema.Literals(["done", "failed", "retry"]),
  reason: Schema.optional(Schema.Literals(["signin", "judge"])),
});

export type DesktopCaptureAnswer = typeof DesktopCaptureAnswer.Type;

/**
 * What the desktop app saw for a job: the page as it read it from the browser, the PNG, and its
 * reading (ADR 0061). The API asks the agent to judge the reading and never keeps it; the capture
 * keeps only the text's hash. `shows_expected` and `shows_account` are what an app without the
 * reading sent: the judge reads them as hints.
 */
export const DesktopCaptureResult = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    png: Schema.String.check(Schema.isMaxLength(30_000_000)),
    url: Schema.String.check(Schema.isMaxLength(4096)),
    title: Schema.String.check(Schema.isMaxLength(500)),
    captured_at: Schema.String,
    viewport: Schema.Struct({
      width: Schema.Number,
      height: Schema.Number,
      device_scale: Schema.Number,
    }),
    user_agent: Schema.String.check(Schema.isMaxLength(512)),
    text_sha256: Schema.NullOr(Schema.String),
    shows_expected: Schema.Boolean,
    shows_account: Schema.Boolean,
    reading: Schema.optional(PageReading),
  }),
  Schema.Struct({
    ok: Schema.Literal(false),
    stage: Schema.Literals(["open", "capture"]),
    error: Schema.String.check(Schema.isMaxLength(300)),
  }),
]);

export type DesktopCaptureResult = typeof DesktopCaptureResult.Type;

export const DeviceCheckedIn = Schema.Struct({
  device_id: Schema.String,
  status: DeviceCheckStatus,
  checks: Schema.Array(DeviceCheckOutcome),
  next_check_in_seconds: Schema.Int,
  /** The oldest agent version the API accepts; an older agent updates now. */
  minimum_agent_version: Schema.optional(Schema.String),
  /** A new token when the current one is old; the old one works for a grace period. */
  token: Schema.optional(Schema.String),
  expected_checks: Schema.Array(DeviceCheckKind),
  /** Scheduled captures for this computer's member to run now (ADR 0058). */
  capture_jobs: Schema.optional(Schema.Array(DesktopCaptureJob)),
});

export type DeviceCheckedIn = typeof DeviceCheckedIn.Type;

/** What the agent shows its person: the device, its workspace and its newest checks. */
export const DeviceAgentMe = Schema.Struct({
  device: Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    hostname: Schema.String,
    platform: DevicePlatform,
    os_version: Schema.String,
    agent_version: Schema.NullOr(Schema.String),
  }),
  workspace: Schema.Struct({ name: Schema.String }),
  person: Schema.Struct({ name: Schema.String }),
  status: DeviceCheckStatus,
  checks: Schema.Array(DeviceCheckOutcome),
});

/**
 * The device agent's own endpoints. Enrolment takes the one-time code and the PKCE verifier as
 * its credential; check-ins and `me` take the agent's token (`DeviceAgentAuthentication`). A
 * check-in replaces the device's checks with the whole expected set, writes its person's
 * `device` check, and records `device.checked` with `DEDUPE_KEYS.deviceCheckIn`.
 */
export class DeviceAgentApi extends HttpApiGroup.make("deviceAgent")
  .add(
    HttpApiEndpoint.post("enrol", "/enrolments", {
      payload: EnrolDevice,
      success: DeviceEnrolled,
      error: [Unauthorized, Invalid],
    }),
    HttpApiEndpoint.post("checkIn", "/check-ins", {
      payload: DeviceCheckIn,
      success: DeviceCheckedIn,
      error: [Invalid],
    }).middleware(DeviceAgentAuthentication),
    HttpApiEndpoint.get("me", "/me", {
      success: DeviceAgentMe,
    }).middleware(DeviceAgentAuthentication),
    HttpApiEndpoint.post("captureResult", "/capture-jobs/:id", {
      params: { id: Schema.String },
      payload: DesktopCaptureResult,
      success: DesktopCaptureAnswer,
      error: [Invalid, NotFound],
    }).middleware(DeviceAgentAuthentication),
  )
  .prefix("/device-agent") {}

// ─── Trust center (phase 4, spec 9.7, 11) ────────────────────────────────────────────────────

/** A trust claim as the shape syncs it. */
export const TrustClaimInfo = Schema.Struct({
  id: Schema.String,
  workspace_id: Schema.String,
  framework_id: Schema.String,
  control_id: Schema.String,
  eligible: Schema.Boolean,
  reason: TrustClaimReason,
  updated_at: Schema.String,
});

export type TrustClaimInfo = typeof TrustClaimInfo.Type;

export const ListTrustClaims = Schema.Struct({
  framework_id: Schema.optional(Schema.String),
  eligible: Schema.optional(Schema.Literals(["true", "false"])),
});

/**
 * What a trust center shows: each active framework with its eligible controls, the subprocessors
 * (vendors with `is_subprocessor` that are not archived) and the published policies. Ids, names
 * and dates only; never a control's notes, a proof or a policy's text.
 */
export const TrustCenterContent = Schema.Struct({
  frameworks: Schema.Array(
    Schema.Struct({
      framework_id: Schema.String,
      key: Schema.String,
      name: Schema.String,
      controls: Schema.Array(
        Schema.Struct({ control_id: Schema.String, scf_id: Schema.String, name: Schema.String }),
      ),
    }),
  ),
  subprocessors: Schema.Array(
    Schema.Struct({
      vendor_id: Schema.String,
      name: Schema.String,
      domain: Schema.NullOr(Schema.String),
      logo: Schema.NullOr(Schema.String),
      data_shared: Schema.Array(Schema.String),
    }),
  ),
  policies: Schema.Array(
    Schema.Struct({ policy_id: Schema.String, name: Schema.String, published_at: Schema.String }),
  ),
});

export type TrustCenterContent = typeof TrustCenterContent.Type;

/**
 * The publish state. `never_published` has no other field set. `stale_at` is the first change to
 * the claims, subprocessors or policies since the last publish; `live` is what the site shows.
 */
export const TrustCenterState = Schema.Struct({
  status: Schema.Union([TrustCenterStatus, Schema.Literal("never_published")]),
  revision: Schema.Number,
  published_at: Time,
  published_by_id: Schema.NullOr(Schema.String),
  withdrawn_at: Time,
  stale_at: Time,
  live: Schema.NullOr(TrustCenterContent),
});

export type TrustCenterState = typeof TrustCenterState.Type;

export const TrustCenterPublished = Schema.Struct({ revision: Schema.Number, txid: Schema.Number });

/**
 * The trust center (spec 9.7). Any member reads the publish state, the claims and the content
 * that publishing now would show (`GET /api/trust-center/content`, built from current rows).
 * Owners and admins publish and withdraw. The public site is its own spec.
 */
export class TrustCenterApi extends HttpApiGroup.make("trustCenter")
  .add(
    HttpApiEndpoint.get("state", "/", {
      success: TrustCenterState,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("claims", "/claims", {
      query: ListTrustClaims,
      success: Schema.Array(TrustClaimInfo),
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("content", "/content", {
      success: TrustCenterContent,
      error: ComplianceErrors,
    }),
    /** Copies the current content into the live site, and clears `stale_at`. */
    HttpApiEndpoint.post("publish", "/publish", {
      success: TrustCenterPublished,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.post("withdraw", "/withdraw", {
      success: TxId,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/trust-center") {}

// ─── Policy templates (spec 9.4) ─────────────────────────────────────────────────────────────

/** A template of `@comp/compliance/policy-templates`, for the web picker. */
export const PolicyTemplateInfo = Schema.Struct({
  /** Kebab case, such as `access-control`. */
  key: Schema.String,
  name: Schema.String,
  description: Schema.String,
  /** The SCF evidence request list items a policy made from it proves, such as `E-GOV-01.16`. */
  evidence: Schema.Array(Schema.String),
  /** The tool facts the body names, in catalog order. */
  facts: Schema.Array(PolicyFact),
});

export type PolicyTemplateInfo = typeof PolicyTemplateInfo.Type;

/** A template with its Markdown: `{{company}}` and `{{<fact>}}` placeholders. */
export const PolicyTemplateDetail = Schema.Struct({
  ...PolicyTemplateInfo.fields,
  body: Schema.String,
});

export type PolicyTemplateDetail = typeof PolicyTemplateDetail.Type;

/** The policy template set. Any member reads it. */
export class PolicyTemplatesApi extends HttpApiGroup.make("policyTemplates")
  .add(
    HttpApiEndpoint.get("list", "/", {
      success: Schema.Array(PolicyTemplateInfo),
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("get", "/:key", {
      params: { key: Schema.String },
      success: PolicyTemplateDetail,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/policy-templates") {}

// ─── Browser sign-ins (ADR 0058) ─────────────────────────────────────────────────────────────

/**
 * A code for one save of a browser sign-in. Owners and admins ask for it with their session; the
 * desktop app's main process sends it with the cookies, so cookies never pass through the window.
 * `signin_id` renews that sign-in (Sign in again) instead of saving a new one.
 */
export const StartBrowserSignin = Schema.Struct({
  label: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  signin_url: Schema.String.check(Schema.isMaxLength(4096)),
  account: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(200)))),
  signin_id: Schema.optional(Schema.String),
});

export const BrowserSigninCode = Schema.Struct({
  /** `bsc1_…`; works once, for 10 minutes. */
  code: Schema.String,
  expires_at: Schema.String,
  /** The site the cookies are kept for, such as `google.com`. */
  site: Schema.String,
});

/** What the desktop app's main process sends: the code, the page it read and the cookies. */
export const SaveBrowserSignin = Schema.Struct({
  code: Schema.String.check(Schema.isMaxLength(200)),
  url: Schema.String.check(Schema.isMaxLength(4096)),
  cookies: BrowserCookies,
});

export const BrowserSigninSaved = Schema.Struct({
  id: Schema.String,
  txid: Schema.Number,
});

/** A browser sign-in as the shape syncs it: never its sealed cookies. */
export const BrowserSigninInfo = Schema.Struct({
  id: Schema.String,
  workspace_id: Schema.String,
  owner_user_id: Schema.NullOr(Schema.String),
  label: Schema.String,
  sites: Schema.Array(Schema.String),
  signin_url: Schema.String,
  account: Schema.NullOr(Schema.String),
  status: Schema.Literals(BROWSER_SIGNIN_STATUSES),
  runner: Schema.Literals(BROWSER_SIGNIN_RUNNERS),
  lost_at: Schema.NullOr(Schema.String),
  last_used_at: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String,
});

export type BrowserSigninInfo = typeof BrowserSigninInfo.Type;

/**
 * Browser sign-ins (ADR 0058). Owners and admins start a save and remove a sign-in with their
 * session; the save itself is authenticated by its single-use code alone.
 */
export class BrowserSigninsApi extends HttpApiGroup.make("browserSignins")
  .add(
    HttpApiEndpoint.post("startSave", "/codes", {
      payload: StartBrowserSignin,
      success: BrowserSigninCode,
      error: ComplianceErrors,
    }).middleware(Authentication),
    HttpApiEndpoint.post("save", "/", {
      payload: SaveBrowserSignin,
      success: BrowserSigninSaved,
      error: [Unauthorized, Invalid],
    }),
    HttpApiEndpoint.delete("remove", "/:id", {
      params: { id: Schema.String },
      success: TxId,
      error: ComplianceErrors,
    }).middleware(Authentication),
    HttpApiEndpoint.patch("setRunner", "/:id", {
      params: { id: Schema.String },
      payload: Schema.Struct({ runner: Schema.Literals(BROWSER_SIGNIN_RUNNERS) }),
      success: TxId,
      error: ComplianceErrors,
    }).middleware(Authentication),
  )
  .prefix("/browser-signins") {}

/** Without `sealed`. */
export const BROWSER_SIGNINS_SYNC_PATH = "/api/shapes/browser-signins";

// Phase 4 shapes (spec 5.5).

/** Without `token_hash`, `previous_token_hash` and `check_details`. */
export const DEVICES_SYNC_PATH = "/api/shapes/devices";

export const TRUST_CLAIMS_SYNC_PATH = "/api/shapes/trust-claims";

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
