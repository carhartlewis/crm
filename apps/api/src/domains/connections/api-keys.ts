import { Option, Schema } from "effect";
import { oktaHost } from "../../integrations/okta/client.ts";
import {
  isGcpProject,
  isGithubLogin,
  isGuid,
  type MicrosoftAppCredentials,
} from "../scans/scan-targets.ts";

/**
 * The `api-key` entries' values (spec 9.1.3): what each entry's fields hold, checked, and the one
 * read call `Connections.complete` makes with them before it saves (`api-keys-adapter.ts`). A check answers the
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

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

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
