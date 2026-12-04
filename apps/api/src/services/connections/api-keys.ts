import { createSign } from "node:crypto";
import type { Integration } from "@comp/integrations";
import type { FetchFn } from "@comp/integrations/oauth-client";
import { Option, Schema } from "effect";
import { oktaHost } from "../okta/client.ts";
import {
  isGcpProject,
  isGithubLogin,
  isGuid,
  type MicrosoftAppCredentials,
} from "../scans/scan-targets.ts";

/**
 * The `api-key` entries' values (spec 9.1.3): what each entry's fields hold, checked, and the one
 * read call `Connections.complete` makes with them before it saves. A check answers the
 * connection's `account_key`: the Google Cloud project of the key, the Microsoft tenant, the
 * GitHub organization or the Okta org. Every call goes to the provider's own fixed host; the only
 * host a person types is an Okta org, and `oktaHost` accepts only `okta.com` and
 * `oktapreview.com` orgs. No value reaches a log or an error message.
 */

/** A Google Cloud service account key, from the JSON file Google gives. */
export interface GcpServiceAccount {
  /** The key file's text, as the scan's credential file. */
  readonly json: string;
  readonly projectId: string;
  readonly clientEmail: string;
  readonly privateKey: string;
}

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

const ServiceAccountKey = Schema.Struct({
  type: Schema.Literal("service_account"),
  project_id: Schema.String,
  client_email: Schema.String,
  private_key: Schema.String,
  token_uri: Schema.optional(Schema.String),
});

const decodeServiceAccount = Schema.decodeUnknownOption(Schema.fromJsonString(ServiceAccountKey));

/** The `gcp` entry's key, or null when it is not a service account key Comp AI can use. */
export function gcpServiceAccount(
  values: Readonly<Record<string, string>>,
): GcpServiceAccount | null {
  const json = values.serviceAccountKey?.trim() ?? "";
  const key = Option.getOrNull(decodeServiceAccount(json));

  if (
    !key ||
    !isGcpProject(key.project_id) ||
    !key.client_email.endsWith(".iam.gserviceaccount.com") ||
    !key.private_key.includes("PRIVATE KEY") ||
    (key.token_uri !== undefined && key.token_uri !== GOOGLE_TOKEN_URL)
  ) {
    return null;
  }

  return {
    json,
    projectId: key.project_id,
    clientEmail: key.client_email,
    privateKey: key.private_key,
  };
}

/** The `azure` and `m365` entries' app registration, or null when an id is not a GUID. */
export function microsoftApp(
  values: Readonly<Record<string, string>>,
): MicrosoftAppCredentials | null {
  const tenantId = values.tenantId?.trim().toLowerCase() ?? "";
  const clientId = values.clientId?.trim().toLowerCase() ?? "";
  const clientSecret = values.clientSecret?.trim() ?? "";

  if (!isGuid(tenantId) || !isGuid(clientId) || clientSecret === "") return null;

  return { tenantId, clientId, clientSecret };
}

/** The `github` entry's organization and token, or null. */
export function githubAccount(
  values: Readonly<Record<string, string>>,
): { readonly organization: string; readonly token: string } | null {
  const organization = values.organization?.trim() ?? "";
  const token = values.token?.trim() ?? "";

  if (!isGithubLogin(organization) || token === "" || /\s/.test(token)) return null;

  return { organization, token };
}

/** The `okta` entry's org host and API token, or null. */
export function oktaAccount(
  values: Readonly<Record<string, string>>,
): { readonly domain: string; readonly apiToken: string } | null {
  const domain = oktaHost(values.domain ?? "");
  const apiToken = values.apiToken?.trim() ?? "";

  if (!domain || apiToken === "" || /\s/.test(apiToken)) return null;

  return { domain, apiToken };
}

export type ApiKeyCheck =
  | { readonly ok: true; readonly accountKey: string }
  /** `invalid`: the values are not the entry's. `refused`: the provider refused them. */
  | { readonly ok: false; readonly reason: "invalid" | "refused" };

/** The provider did not answer, or answered with a server error: try again later. */
export class ApiKeyUnavailable extends Error {
  override readonly name = "ApiKeyUnavailable";
}

export interface ApiKeyChecker {
  /** @throws ApiKeyUnavailable when the provider did not answer. */
  readonly check: (
    integration: string,
    values: Readonly<Record<string, string>>,
  ) => Promise<ApiKeyCheck>;
}

const refused: ApiKeyCheck = { ok: false, reason: "refused" };
const invalidValues: ApiKeyCheck = { ok: false, reason: "invalid" };

const base64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

/**
 * A signed JWT assertion for Google's token endpoint (RFC 7523), read-only scope.
 * @returns null when the private key does not sign.
 */
export function googleAssertion(account: GcpServiceAccount, nowSeconds: number): string | null {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));

  const claims = base64url(
    JSON.stringify({
      iss: account.clientEmail,
      scope: "https://www.googleapis.com/auth/cloud-platform.read-only",
      aud: GOOGLE_TOKEN_URL,
      iat: nowSeconds,
      exp: nowSeconds + 600,
    }),
  );

  try {
    const signature = createSign("RSA-SHA256")
      .update(`${header}.${claims}`)
      .sign(account.privateKey, "base64url");

    return `${header}.${claims}.${signature}`;
  } catch {
    return null;
  }
}

const AccessToken = Schema.Struct({ access_token: Schema.String });

const decodeToken = Schema.decodeUnknownOption(AccessToken);

const GithubOrg = Schema.Struct({ login: Schema.String });

const decodeGithubOrg = Schema.decodeUnknownOption(GithubOrg);

/** 2xx: accepted; 400, 401, 403, 404: refused; anything else: try later. */
function verdict(response: Response) {
  if (response.ok) return "ok" as const;

  if ([400, 401, 403, 404].includes(response.status)) return "refused" as const;

  throw new ApiKeyUnavailable(`The provider answered ${response.status}.`);
}

export function createApiKeyChecker(
  deps: { readonly fetch?: FetchFn; readonly now?: () => number } = {},
): ApiKeyChecker {
  const fetchFn = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;

  const call = async (url: string, init: RequestInit) => {
    try {
      return await fetchFn(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new ApiKeyUnavailable("The provider did not answer.");
    }
  };

  /** An access token from a token endpoint, or null when it refused the credential. */
  const token = async (url: string, form: Record<string, string>) => {
    const response = await call(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(form).toString(),
    });

    if (verdict(response) === "refused") return null;

    const answer = Option.getOrNull(decodeToken(await response.json().catch(() => null)));

    if (!answer) throw new ApiKeyUnavailable("The token endpoint answered something else.");

    return answer.access_token;
  };

  const readWith = async (url: string, headers: Record<string, string>) =>
    verdict(await call(url, { headers: { accept: "application/json", ...headers } }));

  const gcp = async (values: Readonly<Record<string, string>>): Promise<ApiKeyCheck> => {
    const account = gcpServiceAccount(values);

    if (!account) return invalidValues;

    const assertion = googleAssertion(account, Math.floor(now() / 1000));

    if (!assertion) return invalidValues;

    const access = await token(GOOGLE_TOKEN_URL, {
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    });

    if (!access) return refused;

    const read = await readWith(
      `https://cloudresourcemanager.googleapis.com/v1/projects/${encodeURIComponent(account.projectId)}`,
      { authorization: `Bearer ${access}` },
    );

    return read === "ok" ? { ok: true, accountKey: account.projectId } : refused;
  };

  const microsoft = async (
    values: Readonly<Record<string, string>>,
    resource: "https://management.azure.com" | "https://graph.microsoft.com",
    readUrl: string,
  ): Promise<ApiKeyCheck> => {
    const app = microsoftApp(values);

    if (!app) return invalidValues;

    const access = await token(
      `https://login.microsoftonline.com/${encodeURIComponent(app.tenantId)}/oauth2/v2.0/token`,
      {
        grant_type: "client_credentials",
        client_id: app.clientId,
        client_secret: app.clientSecret,
        scope: `${resource}/.default`,
      },
    );

    if (!access) return refused;

    const read = await readWith(readUrl, { authorization: `Bearer ${access}` });

    return read === "ok" ? { ok: true, accountKey: app.tenantId } : refused;
  };

  const github = async (values: Readonly<Record<string, string>>): Promise<ApiKeyCheck> => {
    const account = githubAccount(values);

    if (!account) return invalidValues;

    const response = await call(
      `https://api.github.com/orgs/${encodeURIComponent(account.organization)}`,
      {
        headers: {
          authorization: `Bearer ${account.token}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "Comp AI",
        },
      },
    );

    if (verdict(response) === "refused") return refused;

    const org = Option.getOrNull(decodeGithubOrg(await response.json().catch(() => null)));

    return org ? { ok: true, accountKey: org.login.toLowerCase() } : refused;
  };

  const okta = async (values: Readonly<Record<string, string>>): Promise<ApiKeyCheck> => {
    const account = oktaAccount(values);

    if (!account) return invalidValues;

    const read = await readWith(`https://${account.domain}/api/v1/users?limit=1`, {
      authorization: `SSWS ${account.apiToken}`,
    });

    return read === "ok" ? { ok: true, accountKey: account.domain } : refused;
  };

  return {
    check: async (integration, values) => {
      switch (integration) {
        case "gcp":
          return gcp(values);
        case "azure":
          return microsoft(
            values,
            "https://management.azure.com",
            "https://management.azure.com/subscriptions?api-version=2022-12-01",
          );
        case "m365":
          return microsoft(
            values,
            "https://graph.microsoft.com",
            "https://graph.microsoft.com/v1.0/organization?$select=id",
          );
        case "github":
          return github(values);
        case "okta":
          return okta(values);
        default:
          return invalidValues;
      }
    },
  };
}

/**
 * `ConnectionsDependencies.verifyApiKey` from a checker: the account the values reach, which the
 * connection keeps as its `account_key`. A provider that did not answer throws, and `complete`
 * answers "try again".
 */
export function apiKeyVerifier(checker: ApiKeyChecker) {
  return (
    integration: Pick<Integration, "id">,
    values: Readonly<Record<string, string>>,
  ): Promise<ApiKeyCheck> => checker.check(integration.id, values);
}
