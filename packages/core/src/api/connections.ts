import { Schema } from "effect";
import { ConnectionStatus } from "../compliance/index.ts";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { ComplianceErrors, Time } from "./compliance-common.ts";
import { TxId } from "./record-endpoints.ts";
import { UpstreamUnavailable } from "./errors.ts";
import { Authentication } from "./authentication.ts";

// ─── Connections, scans, findings, links and reports (spec 9.1, 9.3, 11) ─────────────────────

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
