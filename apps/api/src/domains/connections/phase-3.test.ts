import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { integrations } from "@comp/integrations";
import { callConnectionTool, listConnectionTools } from "@comp/integrations/gateway";
import { Effect, Result } from "effect";
import type { ApiKeyCheckerService } from "./api-key-checker.ts";
import { createApiKeyChecker } from "./api-keys-adapter.ts";
import type { Actor } from "./connections.ts";
import { toolsCacheKey } from "./connections-rules.ts";
import { createCredentialSealer, sealCredential, type StoredCredential } from "./credentials.ts";
import { ApiKeyUnavailable } from "./errors.ts";
import type { GithubClient } from "../../integrations/github/client.ts";
import type { OktaClient } from "../../integrations/okta/client.ts";
import { editorAppTools, stepAppTools } from "../workflows/workflow-app-tools.ts";
import { gcpServiceAccount, oktaAccount } from "./api-keys.ts";
import { apiKeyNativeTools } from "./native-tools.ts";
import type { ConnectionRow } from "./connections-store.ts";
import { memoryConnections, TEST_SECRET } from "./testing.ts";

const WS = "ws_1";
const NOW = new Date("2026-12-03T10:00:00Z");

const TENANT = "11111111-2222-4333-8444-555555555555";
const CLIENT = "66666666-7777-4888-9999-000000000000";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

const GCP_KEY = JSON.stringify({
  type: "service_account",
  project_id: "acme-prod",
  client_email: "comp-scan@acme-prod.iam.gserviceaccount.com",
  private_key: PEM,
  token_uri: "https://oauth2.googleapis.com/token",
});

const VALUES = {
  gcp: { serviceAccountKey: GCP_KEY },
  azure: { tenantId: TENANT, clientId: CLIENT, clientSecret: "azure-secret-value" },
  m365: { tenantId: TENANT, clientId: CLIENT, clientSecret: "m365-secret-value" },
  github: { organization: "Acme", token: "github_pat_secret_value" },
  okta: { domain: "https://acme.okta.com/", apiToken: "okta-secret-value" },
} as const;

/** A fake of every provider's endpoints that records the hosts it was asked. */
function providers(options: { readonly refuse?: boolean; readonly down?: boolean } = {}) {
  const hosts: string[] = [];

  const fetchFn = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const headers = new Headers(init?.headers);

    hosts.push(url.host);

    if (options.down) return new Response("", { status: 503 });

    if (options.refuse) return Response.json({ error: "invalid_client" }, { status: 401 });

    if (url.href === "https://oauth2.googleapis.com/token") {
      const form = new URLSearchParams(String(init?.body));
      const [, claims] = (form.get("assertion") ?? "").split(".");
      const decoded = JSON.parse(Buffer.from(claims ?? "", "base64url").toString());

      expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
      expect(decoded).toMatchObject({
        iss: "comp-scan@acme-prod.iam.gserviceaccount.com",
        aud: "https://oauth2.googleapis.com/token",
      });
      expect(decoded.scope).toContain("read-only");

      return Response.json({ access_token: "google-access" });
    }

    if (url.host === "login.microsoftonline.com") {
      const form = new URLSearchParams(String(init?.body));

      expect(url.pathname).toBe(`/${TENANT}/oauth2/v2.0/token`);
      expect(form.get("grant_type")).toBe("client_credentials");

      return Response.json({ access_token: `ms:${form.get("scope")}` });
    }

    if (url.host === "cloudresourcemanager.googleapis.com") {
      expect(headers.get("authorization")).toBe("Bearer google-access");

      return Response.json({ projectId: "acme-prod" });
    }

    if (url.host === "management.azure.com") {
      expect(headers.get("authorization")).toBe("Bearer ms:https://management.azure.com/.default");

      return Response.json({ value: [] });
    }

    if (url.host === "graph.microsoft.com") {
      expect(headers.get("authorization")).toBe("Bearer ms:https://graph.microsoft.com/.default");

      return Response.json({ value: [{ id: TENANT }] });
    }

    if (url.host === "api.github.com") {
      expect(headers.get("authorization")).toBe("Bearer github_pat_secret_value");

      return Response.json({ login: "Acme", id: 1 });
    }

    if (url.host === "acme.okta.com") {
      expect(headers.get("authorization")).toBe("SSWS okta-secret-value");

      return Response.json([]);
    }

    return new Response("", { status: 404 });
  };

  return { hosts, fetch: fetchFn };
}

/** One check, as `Connections.complete` and a scan session make it. */
const check = (
  checker: ApiKeyCheckerService,
  integration: string,
  values: Readonly<Record<string, string>>,
) => Effect.runPromise(checker.check(integration, values));

describe("api-key connect checks (9.1.3, phase 3)", () => {
  test("each entry makes one read with its values and answers the account key", async () => {
    const fake = providers();
    const checker = createApiKeyChecker({ fetch: fake.fetch });

    expect(await check(checker, "gcp", VALUES.gcp)).toEqual({ ok: true, accountKey: "acme-prod" });
    expect(await check(checker, "azure", VALUES.azure)).toEqual({ ok: true, accountKey: TENANT });
    expect(await check(checker, "m365", VALUES.m365)).toEqual({ ok: true, accountKey: TENANT });
    expect(await check(checker, "github", VALUES.github)).toEqual({
      ok: true,
      accountKey: "acme",
    });
    expect(await check(checker, "okta", VALUES.okta)).toEqual({
      ok: true,
      accountKey: "acme.okta.com",
    });

    // Every call goes to the provider's own fixed host.
    expect(new Set(fake.hosts)).toEqual(
      new Set([
        "oauth2.googleapis.com",
        "cloudresourcemanager.googleapis.com",
        "login.microsoftonline.com",
        "management.azure.com",
        "graph.microsoft.com",
        "api.github.com",
        "acme.okta.com",
      ]),
    );
  });

  test("a refused key is refused; values that are not the entry's never leave the API", async () => {
    const refused = createApiKeyChecker({ fetch: providers({ refuse: true }).fetch });

    const ids = ["gcp", "azure", "m365", "github", "okta"] as const;
    const answers = await Promise.all(ids.map((id) => check(refused, id, VALUES[id])));

    expect(answers).toEqual(ids.map(() => ({ ok: false, reason: "refused" })));

    const fake = providers();
    const checker = createApiKeyChecker({ fetch: fake.fetch });

    expect(await check(checker, "gcp", { serviceAccountKey: "{}" })).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(
      await check(checker, "gcp", {
        serviceAccountKey: GCP_KEY.replace(
          "https://oauth2.googleapis.com/token",
          "https://evil.example/token",
        ),
      }),
    ).toMatchObject({ ok: false, reason: "invalid" });
    expect(await check(checker, "azure", { ...VALUES.azure, tenantId: "acme" })).toMatchObject({
      ok: false,
    });
    expect(await check(checker, "github", { ...VALUES.github, organization: "a/b" })).toMatchObject(
      {
        ok: false,
      },
    );
    // Only an Okta org: never a host a person picks.
    expect(
      await check(checker, "okta", { ...VALUES.okta, domain: "metadata.google.internal" }),
    ).toMatchObject({ ok: false, reason: "invalid" });
    expect(
      await check(checker, "okta", { ...VALUES.okta, domain: "acme.okta.com.evil.test" }),
    ).toMatchObject({ ok: false, reason: "invalid" });
    expect(fake.hosts).toEqual([]);

    expect(oktaAccount({ domain: "ACME.oktapreview.com", apiToken: "t" })?.domain).toBe(
      "acme.oktapreview.com",
    );
  });

  test("a provider that does not answer is a retry, not a refusal", async () => {
    const checker = createApiKeyChecker({ fetch: providers({ down: true }).fetch });

    expect(
      await Effect.runPromise(Effect.flip(checker.check("github", VALUES.github))),
    ).toBeInstanceOf(ApiKeyUnavailable);
  });

  test("Connect saves a GitHub connection after the check, sealed, and starts its first scan", async () => {
    const fake = providers();

    const { service, memory, enqueued, run } = memoryConnections(
      {
        members: [
          { workspaceId: WS, userId: "u_owner", role: "owner" },
          { workspaceId: WS, userId: "u_member", role: "member" },
        ],
        vendors: [
          {
            id: "vnd_github",
            workspaceId: WS,
            name: "GitHub",
            domain: "github.com",
            integration: "github",
            status: "active",
          },
        ],
      },
      { apiKeys: createApiKeyChecker({ fetch: fake.fetch }) },
    );

    const as = (userId: string): Actor => ({ userId, activeWorkspaceId: WS });

    const denied = await run(Effect.result(service.start(as("u_member"), "vnd_github", {})));

    expect(Result.isFailure(denied)).toBe(true);

    const start = await run(service.start(as("u_owner"), "vnd_github", {}));

    if (start.kind !== "api-key") throw new Error("Expected an api-key start");

    expect(start.fields.map((field) => [field.key, field.secret])).toEqual([
      ["organization", false],
      ["token", true],
    ]);

    await run(
      service.complete(as("u_owner"), start.connection_id, {
        kind: "api-key",
        values: VALUES.github,
      }),
    );

    const [saved] = memory.state.connections;

    expect(saved).toMatchObject({
      integration: "github",
      key: "github",
      status: "active",
      accountKey: "acme",
    });
    expect(saved?.credentials).not.toContain("github_pat_secret_value");
    expect(enqueued).toEqual([{ connectionId: saved?.id ?? "", trigger: "connect" }]);
  });
});

/** A sealed workspace connection row for an entry. */
async function row(
  id: string,
  integration: string,
  credential: StoredCredential,
  overrides: Partial<ConnectionRow> = {},
): Promise<ConnectionRow> {
  return {
    id,
    workspaceId: WS,
    vendorId: `vnd_${integration}`,
    integration,
    userId: null,
    key: integration,
    accountKey: "",
    access: "read",
    status: "active",
    lastError: null,
    credentials: await sealCredential(createCredentialSealer(TEST_SECRET), WS, id, credential),
    scanIntervalMinutes: 1440,
    nextScanAt: null,
    lastScanAt: null,
    connectedById: "u_owner",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

const vendors = ["gcp", "azure", "m365", "github", "okta", "jira", "linear"].map((id) => ({
  id: `vnd_${id}`,
  workspaceId: WS,
  name: id,
  domain: integrations.find((entry) => entry.id === id)?.domain ?? null,
  integration: id,
  status: "active",
}));

/** Scan sessions over sealed rows of every new provider. */
async function sessionsFor(options: { readonly refuse?: boolean } = {}) {
  const connections = [
    await row("cnx_gcp", "gcp", { kind: "api-key", values: VALUES.gcp }),
    await row("cnx_azure", "azure", { kind: "api-key", values: VALUES.azure }),
    await row("cnx_m365", "m365", { kind: "api-key", values: VALUES.m365 }),
    await row("cnx_github", "github", { kind: "api-key", values: VALUES.github }),
    await row("cnx_broken", "azure", {
      kind: "api-key",
      values: { tenantId: "x", clientId: "y", clientSecret: "z" },
    }),
    await row("cnx_paused", "gcp", { kind: "api-key", values: VALUES.gcp }, { status: "paused" }),
    await row("cnx_okta", "okta", { kind: "api-key", values: VALUES.okta }),
  ];

  const { sessions, run } = memoryConnections(
    {
      members: [{ workspaceId: WS, userId: "u_owner", role: "owner" }],
      vendors,
      connections,
    },
    { apiKeys: createApiKeyChecker({ fetch: providers(options).fetch }) },
  );

  return { open: (connectionId: string) => run(sessions.open(connectionId)) };
}

describe("scan sessions of the new providers (9.1.5, phase 3)", () => {
  test("each provider gets its target and its own credentials for the scan's hour", async () => {
    const sessions = await sessionsFor();
    const expiresAt = new Date(NOW.getTime() + 70 * 60_000);

    expect(await sessions.open("cnx_gcp")).toEqual({
      ok: true,
      target: { provider: "gcp", projectIds: [] },
      credentials: { provider: "gcp", serviceAccountKey: GCP_KEY },
      expiresAt,
    });
    expect(await sessions.open("cnx_azure")).toEqual({
      ok: true,
      target: { provider: "azure", subscriptionIds: [] },
      credentials: { provider: "azure", ...VALUES.azure },
      expiresAt,
    });
    expect(await sessions.open("cnx_m365")).toEqual({
      ok: true,
      target: { provider: "m365" },
      credentials: { provider: "m365", ...VALUES.m365 },
      expiresAt,
    });
    expect(await sessions.open("cnx_github")).toEqual({
      ok: true,
      target: { provider: "github", organization: "Acme" },
      credentials: { provider: "github", token: "github_pat_secret_value" },
      expiresAt,
    });
  });

  test("a refused key or values that no longer fit need a reconnect; a paused or tools-only connection does not scan", async () => {
    const refused = await sessionsFor({ refuse: true });

    expect(await refused.open("cnx_github")).toMatchObject({
      ok: false,
      reason: "credentials",
      code: "signed_out",
    });

    const sessions = await sessionsFor();

    expect(await sessions.open("cnx_broken")).toMatchObject({
      ok: false,
      reason: "credentials",
    });
    expect(await sessions.open("cnx_paused")).toMatchObject({ ok: false, reason: "inactive" });
    expect(await sessions.open("cnx_okta")).toMatchObject({ ok: false, reason: "inactive" });
  });

  test("the Google Cloud key parses only as a service account key", () => {
    expect(gcpServiceAccount(VALUES.gcp)?.projectId).toBe("acme-prod");
    expect(gcpServiceAccount({ serviceAccountKey: "not json" })).toBeNull();
  });
});

describe("Okta and GitHub native tools from api-key connections (9.1.4, phase 3)", () => {
  const okta: OktaClient = {
    listUsers: async () => ({ items: [], after: null }),
    getUser: async () => null,
    listFactors: async () => [],
    listUserRoles: async () => [],
    listAdminUserIds: async () => [],
    listApps: async () => ({ items: [], after: null }),
  };

  const github: GithubClient = {
    organization: async () => null,
    listMembers: async () => ({ items: [], nextPage: null }),
    listRepositories: async () => ({ items: [], nextPage: null }),
    repository: async () => null,
    branchProtection: async () => null,
    branchRules: async () => [],
  };

  test("each module's tools are reads, built from the connection's values", () => {
    const seen: string[] = [];

    const oktaTools = apiKeyNativeTools("okta", VALUES.okta, {
      okta: (account) => {
        seen.push(`${account.domain}:${account.token}`);

        return okta;
      },
    });

    const githubTools = apiKeyNativeTools("github", VALUES.github, {
      github: (account) => {
        seen.push(`${account.organization}:${account.token}`);

        return github;
      },
    });

    expect(oktaTools?.map((tool) => [tool.tool.name, tool.tool.annotations?.readOnlyHint])).toEqual(
      [
        ["list_users", true],
        ["get_user_mfa_factors", true],
        ["list_admin_roles", true],
        ["list_apps", true],
      ],
    );
    expect(
      githubTools?.map((tool) => [tool.tool.name, tool.tool.annotations?.readOnlyHint]),
    ).toEqual([
      ["get_organization", true],
      ["list_members", true],
      ["list_repositories", true],
      ["get_branch_protection", true],
    ]);
    expect(seen).toEqual(["acme.okta.com:okta-secret-value", "Acme:github_pat_secret_value"]);
  });

  test("values that do not fit, or a module without an api-key builder, give no tools", () => {
    expect(apiKeyNativeTools("okta", { domain: "evil.test", apiToken: "t" })).toBeNull();
    expect(apiKeyNativeTools("github", { organization: "", token: "t" })).toBeNull();
    expect(apiKeyNativeTools("google-workspace", VALUES.okta)).toBeNull();
  });
});

describe("Jira and Linear (section 10, phase 3)", () => {
  const mcp: StoredCredential = { kind: "mcp-oauth", tokens: { access_token: "t" } };

  const jiraTools = [
    {
      name: "searchJiraIssuesUsingJql",
      inputSchema: { type: "object" },
      annotations: { readOnlyHint: true },
    },
    { name: "createJiraIssue", inputSchema: { type: "object" } },
  ];

  async function setup() {
    const connections = [
      await row("cnx_jira", "jira", mcp, { scanIntervalMinutes: null, access: "write" }),
      await row("cnx_linear", "linear", mcp, { scanIntervalMinutes: null, access: "write" }),
      await row("cnx_linear_own", "linear", mcp, {
        userId: "u_member",
        key: "linear-2",
        scanIntervalMinutes: null,
      }),
    ];

    const built = memoryConnections({
      members: [
        { workspaceId: WS, userId: "u_owner", role: "owner" },
        { workspaceId: WS, userId: "u_member", role: "member" },
      ],
      vendors,
      connections,
    });

    // The cached tools/list answers, so the test reaches no MCP server.
    await built.kv.set(toolsCacheKey("cnx_jira"), JSON.stringify(jiraTools), 600);
    await built.kv.set(
      toolsCacheKey("cnx_linear"),
      JSON.stringify([
        {
          name: "list_issues",
          inputSchema: { type: "object" },
          annotations: { readOnlyHint: true },
        },
      ]),
      600,
    );

    return built;
  }

  test("both are workspace MCP OAuth entries with tools", () => {
    for (const id of ["jira", "linear"]) {
      const entry = integrations.find((candidate) => candidate.id === id);

      expect(entry?.audience).toBe("workspace");
      expect(entry?.connect.kind).toBe("mcp-oauth");
      expect(entry?.capabilities).toEqual([{ kind: "tools", source: "mcp" }]);
    }
  });

  test("the workflow editor lists their tools by connection id, and a step can grant them", async () => {
    const { service, run } = await setup();

    const listed = await run(service.workspaceToolConnections(WS));

    expect(listed.map((connection) => [connection.id, connection.key, connection.source])).toEqual([
      ["cnx_jira", "jira", "mcp"],
      ["cnx_linear", "linear", "mcp"],
    ]);

    const tools = await run(editorAppTools(service).list({ workspaceId: WS, userId: "u_owner" }));

    expect(tools.map((tool) => [tool.connectionId, tool.app, tool.name])).toEqual([
      ["cnx_jira", "jira", "searchJiraIssuesUsingJql"],
      ["cnx_jira", "jira", "createJiraIssue"],
      ["cnx_linear", "linear", "list_issues"],
    ]);

    const step = stepAppTools(service);

    const caller = {
      workspaceId: WS,
      userId: "u_owner",
      step: {
        runId: "wfr_1",
        nodeKey: "file_issue",
        itemIndex: null,
        grants: [{ kind: "app" as const, connectionId: "cnx_linear", access: "read" as const }],
        preview: false,
      },
    };

    expect((await run(step.list(caller, "cnx_linear")))?.map((tool) => tool.name)).toEqual([
      "list_issues",
    ]);
    // A member's own Linear account is not grantable.
    expect(await run(step.list(caller, "cnx_linear_own"))).toBeNull();
  });
});

describe("the gateway (9.1.4, phase 3)", () => {
  test("an Okta api-key connection lists its native read tools, calling Okta with its key", async () => {
    const fake = providers();

    const { service, run } = memoryConnections(
      {
        members: [{ workspaceId: WS, userId: "u_owner", role: "owner" }],
        vendors,
        connections: [
          await row(
            "cnx_okta",
            "okta",
            { kind: "api-key", values: VALUES.okta },
            { scanIntervalMinutes: null },
          ),
        ],
      },
      { fetch: fake.fetch },
    );

    const [connection] = await run(
      service.gatewayConnections({ userId: "u_owner", workspaceId: WS }),
    );

    if (!connection) throw new Error("Expected the Okta connection");

    expect([connection.key, connection.source]).toEqual(["okta", "native"]);

    const tools = await listConnectionTools(connection);

    expect(tools.map((tool) => [tool.name, tool.annotations?.readOnlyHint])).toEqual([
      ["list_users", true],
      ["get_user_mfa_factors", true],
      ["list_admin_roles", true],
      ["list_apps", true],
    ]);

    expect((await callConnectionTool(connection, "list_apps", {})).isError).not.toBe(true);
    expect(fake.hosts).toContain("acme.okta.com");
  });

  test("a read connection's cached MCP tools keep their annotations, so its reads stay listed", async () => {
    const { service, kv, run } = memoryConnections({
      members: [{ workspaceId: WS, userId: "u_owner", role: "owner" }],
      vendors,
      connections: [
        await row(
          "cnx_jira",
          "jira",
          { kind: "mcp-oauth", tokens: { access_token: "t" } },
          { scanIntervalMinutes: null, access: "read" },
        ),
      ],
    });

    await kv.set(
      toolsCacheKey("cnx_jira"),
      JSON.stringify([
        {
          name: "searchJiraIssuesUsingJql",
          description: "Search issues.",
          inputSchema: { type: "object" },
          annotations: { readOnlyHint: true },
        },
        { name: "createJiraIssue", inputSchema: { type: "object" } },
      ]),
      600,
    );

    const [connection] = await run(
      service.gatewayConnections({ userId: "u_owner", workspaceId: WS }),
    );

    if (!connection) throw new Error("Expected the Jira connection");

    const tools = await listConnectionTools(connection);

    expect(tools.map((tool) => [tool.name, tool.description])).toEqual([
      ["searchJiraIssuesUsingJql", "Search issues."],
    ]);
  });
});
