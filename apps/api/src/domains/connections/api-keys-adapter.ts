import { createSign } from "node:crypto";
import type { FetchFn } from "@comp/integrations/oauth-client";
import { Clock, Effect, Option, Schema } from "effect";
import type { ApiKeyCheckerService } from "./api-key-checker.ts";
import {
  type ApiKeyCheck,
  type GcpServiceAccount,
  gcpServiceAccount,
  githubAccount,
  GOOGLE_TOKEN_URL,
  microsoftApp,
  oktaAccount,
} from "./api-keys.ts";
import { ApiKeyUnavailable } from "./errors.ts";

/**
 * The one read call of each `api-key` entry (spec 9.1.3), over `fetch`: Google's token endpoint
 * and Resource Manager, Microsoft's token endpoint with Azure or Graph, GitHub's organization, and
 * the Okta org's users. Every call goes to the provider's own fixed host, and no value reaches a
 * log or an error message.
 */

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

  throw new ApiKeyUnavailable({ message: `The provider answered ${response.status}.` });
}

/**
 * The checker over `fetch`. Each check makes its read calls and answers the account the values
 * reach; a provider that did not answer is `ApiKeyUnavailable`, a retry and not a refusal.
 */
export function createApiKeyChecker(deps: { readonly fetch?: FetchFn } = {}): ApiKeyCheckerService {
  const fetchFn = deps.fetch ?? fetch;

  const call = async (url: string, init: RequestInit) => {
    try {
      return await fetchFn(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new ApiKeyUnavailable({ message: "The provider did not answer." });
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

    if (!answer) {
      throw new ApiKeyUnavailable({ message: "The token endpoint answered something else." });
    }

    return answer.access_token;
  };

  const readWith = async (url: string, headers: Record<string, string>) =>
    verdict(await call(url, { headers: { accept: "application/json", ...headers } }));

  const gcp = async (
    values: Readonly<Record<string, string>>,
    now: number,
  ): Promise<ApiKeyCheck> => {
    const account = gcpServiceAccount(values);

    if (!account) return invalidValues;

    const assertion = googleAssertion(account, Math.floor(now / 1000));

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

  const checkAt = async (
    integration: string,
    values: Readonly<Record<string, string>>,
    now: number,
  ): Promise<ApiKeyCheck> => {
    switch (integration) {
      case "gcp":
        return gcp(values, now);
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
  };

  return {
    check: Effect.fnUntraced(function* (integration, values) {
      const now = yield* Clock.currentTimeMillis;

      return yield* Effect.tryPromise({
        try: () => checkAt(integration, values, now),
        catch: (cause) =>
          cause instanceof ApiKeyUnavailable
            ? cause
            : new ApiKeyUnavailable({ message: "The provider did not answer." }),
      });
    }),
  };
}
