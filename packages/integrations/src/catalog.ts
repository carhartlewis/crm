/**
 * The apps a workspace or a member can connect (spec 9.1.1). Every vendor is one kind of record,
 * and an entry here is what lets a vendor connect: the entry says who connects it (`audience`),
 * how (`connect`) and what a connection gives (`capabilities`). A connection is the same for every
 * entry; nothing else is per-app.
 *
 * - `mcp-oauth` entries are remote MCP servers that authorize with standard MCP OAuth (RFC 9728
 *   discovery, PKCE, then a Client ID Metadata Document or dynamic client registration). Scopes,
 *   endpoints and client registration are discovered from `mcpUrl` at connect time, and the
 *   read/write choice is applied to the tools the server publishes (see `access.ts`).
 * - `oauth` entries name their scopes on purpose; the API config holds each client id and secret.
 * - `aws-role` entries connect through a role the API assumes with an external id it makes.
 * - `api-key` entries take the fields they list.
 *
 * Client-safe: no secret lives here. To add an app, add one entry; its logo comes from context.dev
 * by `domain`. Remote MCP servers are listed at https://integrations.sh/?kind=mcp.
 */

/** Who connects an entry. */
export const INTEGRATION_AUDIENCES = ["workspace", "personal"] as const;

/**
 * `workspace`: one account of the company, connected by owners and admins (AWS, Google
 * Workspace). `personal`: one member's own account, seen only by that member (Granola).
 */
export type IntegrationAudience = (typeof INTEGRATION_AUDIENCES)[number];

/** The OAuth clients the API config holds a client id and secret for. */
export const OAUTH_CLIENTS = ["slack", "google-admin"] as const;

export type OAuthClientKey = (typeof OAUTH_CLIENTS)[number];

/** Tool sets the API builds itself from a connection's credentials, as `LocalTool`s. */
export const NATIVE_TOOL_MODULES = ["slack", "google-workspace", "okta", "github"] as const;

export type NativeToolModule = (typeof NATIVE_TOOL_MODULES)[number];

/** The providers Prowler scans. */
export const SCAN_PROVIDERS = ["aws", "gcp", "azure", "github", "m365", "googleworkspace"] as const;

export type ScanProvider = (typeof SCAN_PROVIDERS)[number];

/**
 * The sandbox base a scan runs on: `python` is Prowler in its venv; `powershell` adds PowerShell
 * 7 and the Microsoft modules that the Azure and Microsoft 365 checks call.
 */
export const SCAN_BASES = ["python", "powershell"] as const;

export type ScanBase = (typeof SCAN_BASES)[number];

/** Today's discovered MCP OAuth. */
export interface McpOAuthConnect {
  readonly kind: "mcp-oauth";
  /** Streamable HTTP endpoint. */
  readonly mcpUrl: string;
}

/** OAuth with a client the API config holds, and the scopes the entry needs. */
export interface OAuthConnect {
  readonly kind: "oauth";
  readonly client: OAuthClientKey;
  readonly authorizeUrl: string;
  readonly tokenUrl: string;
  readonly scopes: readonly string[];
}

/** A role ARN, and an external id that the API makes. */
export interface AwsRoleConnect {
  readonly kind: "aws-role";
}

export interface ApiKeyField {
  readonly key: string;
  readonly label: string;
  /** Whether the value is a secret, shown masked and never read back. */
  readonly secret: boolean;
}

export interface ApiKeyConnect {
  readonly kind: "api-key";
  readonly fields: readonly ApiKeyField[];
}

export type ConnectMethod = McpOAuthConnect | OAuthConnect | AwsRoleConnect | ApiKeyConnect;

export type ConnectKind = ConnectMethod["kind"];

/** Tools proxied through the gateway from the entry's MCP server. */
export interface McpToolsCapability {
  readonly kind: "tools";
  readonly source: "mcp";
}

/** Tools the API builds from the connection's credentials (`LocalTool`s). */
export interface NativeToolsCapability {
  readonly kind: "tools";
  readonly source: "native";
  readonly module: NativeToolModule;
}

export type ToolsCapability = McpToolsCapability | NativeToolsCapability;

/** A Prowler scan of the connected account, on the connection's interval. */
export interface ScanCapability {
  readonly kind: "scan";
  readonly scanner: "prowler";
  readonly provider: ScanProvider;
  readonly base: ScanBase;
  readonly defaultIntervalMinutes: number;
}

export type Capability = ToolsCapability | ScanCapability;

export interface Integration {
  /**
   * Stable id, stored on each connection and vendor. Also the default connection key and tool
   * prefix, such as `granola__list_meetings`, so use lowercase letters, digits and `-` only.
   */
  readonly id: string;
  readonly name: string;
  /**
   * The vendor's domain: a vendor with this domain gets this entry (spec 9.1.2), its logo comes
   * from context.dev by this domain, and `https://integrations.sh/<domain>/` is its directory
   * entry.
   */
  readonly domain: string;
  /** One line for people choosing what to connect. */
  readonly summary: string;
  /** What a connection gives the agent. The model reads it to decide which tools to search. */
  readonly description: string;
  readonly audience: IntegrationAudience;
  readonly connect: ConnectMethod;
  readonly capabilities: readonly Capability[];
}

/** An entry that connects with MCP OAuth: today's OAuth flow and gateway take only these. */
export type McpIntegration = Integration & { readonly connect: McpOAuthConnect };

/** Every scan provider's default interval: one day. */
export const DEFAULT_SCAN_INTERVAL_MINUTES = 1440;

/** The bounds of `connection.scan_interval_minutes`: 1 hour to 30 days. */
export const SCAN_INTERVAL_MIN_MINUTES = 60;
export const SCAN_INTERVAL_MAX_MINUTES = 43_200;

/** What the vendor sheet offers: 1 h, 6 h, 12 h, 24 h and 7 d. */
export const SCAN_INTERVAL_CHOICES = [60, 360, 720, 1440, 10_080] as const;

/** Whether a scan interval is within the bounds the `connection` table checks. */
export function isScanInterval(minutes: number) {
  return (
    Number.isInteger(minutes) &&
    minutes >= SCAN_INTERVAL_MIN_MINUTES &&
    minutes <= SCAN_INTERVAL_MAX_MINUTES
  );
}

const mcpTools: McpToolsCapability = { kind: "tools", source: "mcp" };

/** A daily Prowler scan of the connected account. */
function prowlerScan(provider: ScanProvider, base: ScanBase = "python"): ScanCapability {
  return {
    kind: "scan",
    scanner: "prowler",
    provider,
    base,
    defaultIntervalMinutes: DEFAULT_SCAN_INTERVAL_MINUTES,
  };
}

/** A member's own account on a remote MCP server: today's catalog apps. */
function personalMcp<const Id extends string>(entry: {
  readonly id: Id;
  readonly name: string;
  readonly domain: string;
  readonly summary: string;
  readonly description: string;
  readonly mcpUrl: string;
}) {
  return {
    id: entry.id,
    name: entry.name,
    domain: entry.domain,
    summary: entry.summary,
    description: entry.description,
    audience: "personal",
    connect: { kind: "mcp-oauth", mcpUrl: entry.mcpUrl },
    capabilities: [mcpTools],
  } as const satisfies McpIntegration;
}

export const integrations = [
  // Workspace accounts, connected once by owners and admins.
  {
    id: "aws",
    name: "AWS",
    domain: "aws.amazon.com",
    summary: "Cloud security scans of an AWS account.",
    description:
      "An AWS account, scanned read-only for misconfigurations through a role that trusts Comp AI.",
    audience: "workspace",
    connect: { kind: "aws-role" },
    capabilities: [prowlerScan("aws")],
  },
  {
    id: "gcp",
    name: "Google Cloud",
    domain: "cloud.google.com",
    summary: "Cloud security scans of Google Cloud projects.",
    description:
      "Google Cloud projects, scanned read-only for misconfigurations with a service account that has the Viewer and Security Reviewer roles.",
    audience: "workspace",
    connect: {
      kind: "api-key",
      fields: [{ key: "serviceAccountKey", label: "Service account key (JSON)", secret: true }],
    },
    capabilities: [prowlerScan("gcp")],
  },
  {
    id: "azure",
    name: "Microsoft Azure",
    domain: "azure.microsoft.com",
    summary: "Cloud security scans of Azure subscriptions.",
    description:
      "Azure subscriptions, scanned read-only for misconfigurations with an app registration that has the Reader and Security Reader roles.",
    audience: "workspace",
    connect: {
      kind: "api-key",
      fields: [
        { key: "tenantId", label: "Directory (tenant) ID", secret: false },
        { key: "clientId", label: "Application (client) ID", secret: false },
        { key: "clientSecret", label: "Client secret", secret: true },
      ],
    },
    capabilities: [prowlerScan("azure", "powershell")],
  },
  {
    id: "m365",
    name: "Microsoft 365",
    domain: "microsoft.com",
    summary: "Security scans of Microsoft 365 and Entra ID.",
    description:
      "The company's Microsoft 365 tenant, scanned read-only for misconfigurations in Entra ID, Exchange Online, SharePoint and Teams with an app registration that has read-only Graph permissions.",
    audience: "workspace",
    connect: {
      kind: "api-key",
      fields: [
        { key: "tenantId", label: "Directory (tenant) ID", secret: false },
        { key: "clientId", label: "Application (client) ID", secret: false },
        { key: "clientSecret", label: "Client secret", secret: true },
      ],
    },
    capabilities: [prowlerScan("m365", "powershell")],
  },
  {
    id: "github",
    name: "GitHub",
    domain: "github.com",
    summary: "Repositories, members and organization settings, with security scans.",
    description:
      "The company's GitHub organization: list repositories with their branch protection, members with their two-factor state, and organization settings. Scanned read-only for misconfigurations.",
    audience: "workspace",
    connect: {
      kind: "api-key",
      fields: [
        { key: "organization", label: "Organization", secret: false },
        { key: "token", label: "Fine-grained access token (read-only)", secret: true },
      ],
    },
    capabilities: [{ kind: "tools", source: "native", module: "github" }, prowlerScan("github")],
  },
  {
    id: "okta",
    name: "Okta",
    domain: "okta.com",
    summary: "Users, MFA factors and admin roles.",
    description:
      "The company's Okta directory: list users with their status and MFA factors, groups, and admin roles and who holds them.",
    audience: "workspace",
    connect: {
      kind: "api-key",
      // The API calls only an Okta host (`*.okta.com`, `*.oktapreview.com`), never another domain.
      fields: [
        { key: "domain", label: "Okta domain, such as acme.okta.com", secret: false },
        { key: "apiToken", label: "API token (read-only administrator)", secret: true },
      ],
    },
    capabilities: [{ kind: "tools", source: "native", module: "okta" }],
  },
  {
    id: "jira",
    name: "Jira",
    domain: "atlassian.com",
    summary: "Issues and projects for workflows.",
    description:
      "The company's Jira and Confluence on Atlassian Cloud: search and read issues, projects and pages, and with write access create and update issues and comments.",
    audience: "workspace",
    connect: { kind: "mcp-oauth", mcpUrl: "https://mcp.atlassian.com/v1/mcp" },
    capabilities: [mcpTools],
  },
  {
    id: "linear",
    name: "Linear",
    domain: "linear.app",
    summary: "Issues and projects for workflows.",
    description:
      "The company's Linear workspace: teams, projects, cycles and issues with their state, priority and assignee, and with write access create and update issues and comments.",
    audience: "workspace",
    connect: { kind: "mcp-oauth", mcpUrl: "https://mcp.linear.app/mcp" },
    capabilities: [mcpTools],
  },
  {
    id: "google-workspace",
    name: "Google Workspace",
    domain: "workspace.google.com",
    summary: "Users, 2-step verification and admin roles.",
    description:
      "The company's Google Workspace directory: list users with their 2-step verification state, and admin roles and who holds them.",
    audience: "workspace",
    connect: {
      kind: "oauth",
      client: "google-admin",
      authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      scopes: [
        "https://www.googleapis.com/auth/admin.directory.user.readonly",
        "https://www.googleapis.com/auth/admin.directory.rolemanagement.readonly",
      ],
    },
    capabilities: [{ kind: "tools", source: "native", module: "google-workspace" }],
  },
  {
    id: "slack",
    name: "Slack",
    domain: "slack.com",
    summary: "Chat with the agent and post from workflows.",
    description:
      "The company's Slack, installed once per Slack team: members chat with the agent there, and workflow steps post messages to channels.",
    audience: "workspace",
    connect: {
      kind: "oauth",
      client: "slack",
      authorizeUrl: "https://slack.com/oauth/v2/authorize",
      tokenUrl: "https://slack.com/api/oauth.v2.access",
      scopes: ["chat:write", "im:history", "files:write"],
    },
    capabilities: [{ kind: "tools", source: "native", module: "slack" }],
  },
  // Members' own accounts.
  personalMcp({
    id: "granola",
    name: "Granola",
    domain: "granola.ai",
    summary: "Meeting notes and transcripts.",
    description:
      "Granola meeting notes: search meetings by person, company, topic or date, and read their notes, summaries and transcripts.",
    mcpUrl: "https://mcp.granola.ai/mcp",
  }),
  personalMcp({
    id: "superhuman",
    name: "Superhuman",
    domain: "superhuman.com",
    summary: "Email: search, read, draft and send.",
    description:
      "The user's Superhuman mailbox: search and read email threads, and draft, reply to or send messages.",
    mcpUrl: "https://mcp.mail.superhuman.com/mcp",
  }),
  // Enrichment and prospecting
  personalMcp({
    id: "apollo",
    name: "Apollo",
    domain: "apollo.io",
    summary: "People and company data, emails and phone numbers.",
    description:
      "Apollo's B2B database: search and enrich people and companies by name, domain, title or industry, and find work emails and phone numbers.",
    mcpUrl: "https://mcp.apollo.io/mcp",
  }),
  personalMcp({
    id: "lusha",
    name: "Lusha",
    domain: "lusha.com",
    summary: "Contact and company data for prospecting.",
    description:
      "Lusha's B2B data: find and enrich contacts and companies, with work emails, phone numbers, roles and firmographics.",
    mcpUrl: "https://mcp.lusha.com/",
  }),
  personalMcp({
    id: "explorium",
    name: "Explorium",
    domain: "explorium.ai",
    summary: "Firmographics, technographics and buying signals.",
    description:
      "Explorium's B2B data: match and enrich companies and people, with firmographics, technographics, funding, hiring and intent signals.",
    mcpUrl: "https://mcp.explorium.ai/mcp",
  }),
  personalMcp({
    id: "clay",
    name: "Clay",
    domain: "clay.com",
    summary: "Enrichment from many data providers.",
    description:
      "The user's Clay workspace: enrich people and companies from many data providers, and read and run Clay tables.",
    mcpUrl: "https://api.clay.com/v3/mcp",
  }),
  personalMcp({
    id: "harmonic",
    name: "Harmonic",
    domain: "harmonic.ai",
    summary: "Startups: funding, headcount and founders.",
    description:
      "Harmonic's startup data: search companies and people, with funding rounds, investors, headcount growth and founder backgrounds.",
    mcpUrl: "https://mcp.api.harmonic.ai",
  }),
  personalMcp({
    id: "happenstance",
    name: "Happenstance",
    domain: "happenstance.ai",
    summary: "Search the people in your network.",
    description:
      "Happenstance people search over the user's professional network: find who they or their team know at a company or with a given background.",
    mcpUrl: "https://happenstance.ai/mcp",
  }),
  personalMcp({
    id: "common-room",
    name: "Common Room",
    domain: "commonroom.io",
    summary: "Signals about people and accounts.",
    description:
      "Common Room's go-to-market data: look up people and accounts, with their activity and buying signals across product, community and the web.",
    mcpUrl: "https://mcp.commonroom.io/mcp",
  }),
  personalMcp({
    id: "fairvalid",
    name: "FairValid",
    domain: "fairvalid.com",
    summary: "Email address verification.",
    description:
      "FairValid email verification: check whether an email address is valid and deliverable before it is saved or used.",
    mcpUrl: "https://mcp.fairvalid.com/mcp",
  }),
  // Research and news
  personalMcp({
    id: "tavily",
    name: "Tavily",
    domain: "tavily.com",
    summary: "Web search and page extraction.",
    description:
      "Tavily web search: search the web, extract the content of pages, and crawl or map websites.",
    mcpUrl: "https://mcp.tavily.com/mcp/",
  }),
  personalMcp({
    id: "you-com",
    name: "You.com",
    domain: "you.com",
    summary: "Real-time web and news search.",
    description: "You.com search: real-time web and news results, and the content of web pages.",
    mcpUrl: "https://api.you.com/mcp",
  }),
  personalMcp({
    id: "search1api",
    name: "Search1API",
    domain: "search1api.com",
    summary: "Web and news search, and page crawling.",
    description: "Search1API: web and news search, page crawling and site maps.",
    mcpUrl: "https://mcp.search1api.com/mcp",
  }),
  personalMcp({
    id: "specstream",
    name: "Specstream",
    domain: "specstream.ai",
    summary: "Find and extract structured data from the live web.",
    description:
      "Specstream live-web data: find, extract and enrich structured data, such as company and people lists, from the web.",
    mcpUrl: "https://api.specstream.ai/mcp",
  }),
  personalMcp({
    id: "similarweb",
    name: "Similarweb",
    domain: "similarweb.com",
    summary: "Website traffic and digital intelligence.",
    description:
      "Similarweb data about websites and companies: traffic, engagement, traffic sources, rankings and competitors.",
    mcpUrl: "https://mcp.similarweb.com",
  }),
  personalMcp({
    id: "cb-insights",
    name: "CB Insights",
    domain: "cbinsights.com",
    summary: "Private companies, funding and markets.",
    description:
      "CB Insights private-market data: companies, funding, investors, acquisitions and market research.",
    mcpUrl: "https://mcp.cbinsights.com",
  }),
  personalMcp({
    id: "factiva",
    name: "Factiva",
    domain: "dowjones.com",
    summary: "News and business information.",
    description:
      "Dow Jones Factiva: search licensed news and business publications about companies, people and industries.",
    mcpUrl: "https://factiva.mcp.shared-data.dowjones.io/mcp",
  }),
  // Meetings
  personalMcp({
    id: "fireflies",
    name: "Fireflies",
    domain: "fireflies.ai",
    summary: "Meeting recordings, transcripts and summaries.",
    description:
      "Fireflies meetings: search meetings by person, company, topic or date, and read their transcripts, summaries and action items.",
    mcpUrl: "https://api.fireflies.ai/mcp",
  }),
  personalMcp({
    id: "fathom",
    name: "Fathom",
    domain: "fathom.ai",
    summary: "Meeting recordings, transcripts and summaries.",
    description:
      "Fathom meetings: search recorded meetings, and read their transcripts, summaries and action items.",
    mcpUrl: "https://api.fathom.ai/mcp",
  }),
  personalMcp({
    id: "otter",
    name: "Otter",
    domain: "otter.ai",
    summary: "Meeting transcripts and summaries.",
    description:
      "Otter meetings: search meetings and conversations, and read their transcripts, summaries and action items.",
    mcpUrl: "https://mcp.otter.ai/mcp",
  }),
  personalMcp({
    id: "grain",
    name: "Grain",
    domain: "grain.com",
    summary: "Meeting recordings and conversation intelligence.",
    description:
      "Grain meetings: search recorded calls, and read their transcripts, notes, highlights and deal insights.",
    mcpUrl: "https://api.grain.com/_/mcp",
  }),
  personalMcp({
    id: "circleback",
    name: "Circleback",
    domain: "circleback.ai",
    summary: "Meeting notes, transcripts and action items.",
    description:
      "Circleback meetings: search meetings, and read their notes, transcripts and action items.",
    mcpUrl: "https://app.circleback.ai/api/mcp",
  }),
  personalMcp({
    id: "read-ai",
    name: "Read AI",
    domain: "read.ai",
    summary: "Meeting reports and transcripts.",
    description:
      "Read AI meetings: search meetings, and read their reports, transcripts and action items.",
    mcpUrl: "https://api.read.ai/mcp",
  }),
  personalMcp({
    id: "fellow",
    name: "Fellow",
    domain: "fellow.ai",
    summary: "Meeting notes, recordings and action items.",
    description:
      "Fellow meetings: search meetings, and read their notes, transcripts and action items.",
    mcpUrl: "https://fellow.app/mcp",
  }),
  personalMcp({
    id: "sybill",
    name: "Sybill",
    domain: "sybill.ai",
    summary: "Sales call notes and deal summaries.",
    description:
      "Sybill sales calls: read call summaries, deal context and follow-ups from the user's sales meetings.",
    mcpUrl: "https://mcp.sybill.ai/mcp",
  }),
  // Scheduling and outreach
  personalMcp({
    id: "calendly",
    name: "Calendly",
    domain: "calendly.com",
    summary: "Scheduling links and booked meetings.",
    description:
      "The user's Calendly: event types, scheduling links, booked meetings and invitees.",
    mcpUrl: "https://mcp.calendly.com",
  }),
  personalMcp({
    id: "cal-com",
    name: "Cal.com",
    domain: "cal.com",
    summary: "Scheduling links and bookings.",
    description: "The user's Cal.com: event types, availability and bookings.",
    mcpUrl: "https://mcp.cal.com/mcp",
  }),
  personalMcp({
    id: "outreach",
    name: "Outreach",
    domain: "outreach.io",
    summary: "Sales sequences, prospects and accounts.",
    description: "The user's Outreach: prospects, accounts, sequences and their activity.",
    mcpUrl: "https://api.outreach.io/mcp/",
  }),
  personalMcp({
    id: "instantly",
    name: "Instantly",
    domain: "instantly.ai",
    summary: "Cold email campaigns and leads.",
    description: "The user's Instantly: email campaigns, leads, replies and campaign results.",
    mcpUrl: "https://mcp.instantly.ai/mcp",
  }),
  personalMcp({
    id: "lemlist",
    name: "lemlist",
    domain: "lemlist.com",
    summary: "Outreach campaigns and leads.",
    description: "The user's lemlist: multichannel campaigns, leads and their activity.",
    mcpUrl: "https://app.lemlist.com/mcp",
  }),
  personalMcp({
    id: "mixmax",
    name: "Mixmax",
    domain: "mixmax.com",
    summary: "Email sequences, tracking and meetings.",
    description: "The user's Mixmax: email sequences, email tracking and meeting scheduling.",
    mcpUrl: "https://mcp.mixmax.com/mcp",
  }),
  // Other CRMs
  personalMcp({
    id: "attio",
    name: "Attio",
    domain: "attio.com",
    summary: "CRM records, lists, notes and tasks.",
    description: "The user's Attio CRM: companies, people, deals, lists, notes and tasks.",
    mcpUrl: "https://mcp.attio.com/mcp",
  }),
  personalMcp({
    id: "close",
    name: "Close",
    domain: "close.com",
    summary: "CRM leads, contacts and opportunities.",
    description: "The user's Close CRM: leads, contacts, opportunities, calls, emails and tasks.",
    mcpUrl: "https://mcp.close.com/mcp",
  }),
  personalMcp({
    id: "streak",
    name: "Streak",
    domain: "streak.com",
    summary: "Gmail CRM pipelines and boxes.",
    description:
      "The user's Streak CRM in Gmail: pipelines, boxes, contacts and their email threads.",
    mcpUrl: "https://api.streak.com/mcp",
  }),
  // Customers and deals
  personalMcp({
    id: "stripe",
    name: "Stripe",
    domain: "stripe.com",
    summary: "Customers, subscriptions and invoices.",
    description: "The user's Stripe account: customers, subscriptions, invoices and payments.",
    mcpUrl: "https://mcp.stripe.com",
  }),
  personalMcp({
    id: "pandadoc",
    name: "PandaDoc",
    domain: "pandadoc.com",
    summary: "Proposals, quotes and contracts.",
    description: "The user's PandaDoc: proposals, quotes and contracts, and their status.",
    mcpUrl: "https://mcp.pandadoc.com/v1/mcp",
  }),
  personalMcp({
    id: "crossbeam",
    name: "Crossbeam",
    domain: "crossbeam.com",
    summary: "Partner account overlaps.",
    description:
      "The user's Crossbeam: which partners share an account, customer or open opportunity.",
    mcpUrl: "https://mcp.crossbeam.com",
  }),
  personalMcp({
    id: "intercom",
    name: "Intercom",
    domain: "intercom.com",
    summary: "Customer conversations and support.",
    description: "The user's Intercom: customer conversations, contacts and companies.",
    mcpUrl: "https://mcp.intercom.com/mcp",
  }),
  personalMcp({
    id: "pylon",
    name: "Pylon",
    domain: "usepylon.com",
    summary: "B2B support issues and accounts.",
    description: "The user's Pylon: support issues, accounts and their conversations.",
    mcpUrl: "https://mcp.usepylon.com/",
  }),
] as const satisfies readonly Integration[];

export type IntegrationId = (typeof integrations)[number]["id"];

const byId = new Map<string, Integration>(integrations.map((entry) => [entry.id, entry]));

const byDomain = new Map<string, Integration>(integrations.map((entry) => [entry.domain, entry]));

export function integrationById(id: string): Integration | undefined {
  return byId.get(id);
}

export function isIntegrationId(value: string): value is IntegrationId {
  return byId.has(value);
}

/** The entry a vendor with this domain gets (spec 9.1.2): an exact match, lowercase. */
export function integrationForDomain(domain: string): Integration | undefined {
  return byDomain.get(domain.trim().toLowerCase());
}

export function isMcpIntegration(integration: Integration): integration is McpIntegration {
  return integration.connect.kind === "mcp-oauth";
}

/** The entries that connect with MCP OAuth: today's personal apps. */
export const mcpIntegrations: readonly McpIntegration[] = integrations.flatMap((entry) =>
  isMcpIntegration(entry) ? [entry] : [],
);

/** The entry's scan, when it has one. */
export function scanCapability(integration: Integration): ScanCapability | undefined {
  return integration.capabilities.find((capability) => capability.kind === "scan");
}

/** The entry's tools, when it has them. */
export function toolsCapability(integration: Integration): ToolsCapability | undefined {
  return integration.capabilities.find((capability) => capability.kind === "tools");
}

/**
 * A vendor's or connection's `integration` for a workspace custom connector: `custom:<id>`, the
 * `custom_connector` row id.
 */
export const CUSTOM_INTEGRATION_PREFIX = "custom:";

export function customIntegrationId(connectorId: string) {
  return `${CUSTOM_INTEGRATION_PREFIX}${connectorId}`;
}

/** The connector id of a `custom:<id>` integration, or null for a catalog id. */
export function customConnectorIdOf(integration: string) {
  return integration.startsWith(CUSTOM_INTEGRATION_PREFIX)
    ? integration.slice(CUSTOM_INTEGRATION_PREFIX.length) || null
    : null;
}

/** The directory entry for an integration on integrations.sh. */
export function directoryUrl(integration: Integration) {
  return `https://integrations.sh/${integration.domain}/`;
}
