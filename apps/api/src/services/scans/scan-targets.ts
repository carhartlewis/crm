import type { ScanBase, ScanProvider } from "@comp/integrations";
import { awsScanNetwork, isAwsRegion, type ScanNetwork } from "./aws-network.ts";

/**
 * What one scan covers for each provider, and what Prowler needs for it (spec 9.1.5), ported from
 * comp-neo's `packages/security/src/cloud-scan/scan-targets.ts`: its flags, the variables that hold
 * the credential, the hosts it may reach and the sandbox base it runs on. Every value is checked
 * before it reaches a command.
 */

/** The providers a connection scans today; Google Workspace has no scan entry yet. */
export type ScannedProvider = Exclude<ScanProvider, "googleworkspace">;

export type ScanTarget =
  | {
      readonly provider: "aws";
      readonly accountId: string;
      readonly regions: readonly string[];
    }
  /** No project ids: every project the service account can read. */
  | { readonly provider: "gcp"; readonly projectIds: readonly string[] }
  /** No subscription ids: every subscription the app registration can read. */
  | { readonly provider: "azure"; readonly subscriptionIds: readonly string[] }
  | { readonly provider: "m365" }
  | { readonly provider: "github"; readonly organization: string };

/** Short-lived STS credentials for one AWS scan. */
export interface AwsScanCredentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken: string;
}

/** A Microsoft Entra app registration with a client secret (Azure and Microsoft 365). */
export interface MicrosoftAppCredentials {
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret: string;
}

/** The credential one scan uses, opened only to start it. Never on disk, in a log or a job. */
export type ScanCredentials =
  | ({ readonly provider: "aws" } & AwsScanCredentials)
  | { readonly provider: "gcp"; readonly serviceAccountKey: string }
  | ({ readonly provider: "azure" | "m365" } & MicrosoftAppCredentials)
  | { readonly provider: "github"; readonly token: string };

/**
 * Where the scan command writes a key file (Google Cloud), mode 600, from the
 * `COMPAI_CREDENTIAL_FILE` variable it removes first; it deletes the file when Prowler ends.
 */
export const CREDENTIAL_PATH = "/tmp/scan/credential";

/**
 * The sandbox base of each provider. Azure and Microsoft 365 checks call PowerShell modules, so
 * they run on the base that adds PowerShell; the catalog's `scan.base` says the same.
 */
export const SCAN_BASE_BY_PROVIDER = {
  aws: "python",
  gcp: "python",
  github: "python",
  azure: "powershell",
  m365: "powershell",
} as const satisfies Record<ScannedProvider, ScanBase>;

/**
 * The hosts each provider's scan may reach; every other host is denied. AWS lists the exact hosts
 * of its reviewed operation manifest instead (`aws-network.ts`).
 */
export const PROVIDER_HOSTS = {
  gcp: ["googleapis.com", "*.googleapis.com"],
  azure: [
    "login.microsoftonline.com",
    "management.azure.com",
    "graph.microsoft.com",
    "api.loganalytics.io",
    "*.vault.azure.net",
  ],
  // Graph, and Exchange Online and Teams through PowerShell.
  m365: [
    "login.microsoftonline.com",
    "*.microsoftonline.com",
    "login.windows.net",
    "graph.microsoft.com",
    "outlook.office365.com",
    "*.office365.com",
    "outlook.office.com",
    "*.office.com",
    "teams.microsoft.com",
    "*.teams.microsoft.com",
    "*.sharepoint.com",
  ],
  github: ["api.github.com"],
} as const satisfies Record<Exclude<ScannedProvider, "aws">, readonly string[]>;

const AWS_ACCOUNT = /^\d{12}$/;

const GCP_PROJECT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/** A Microsoft Entra tenant, client or subscription id. */
export const isGuid = (value: string) => GUID.test(value);

/** A GitHub organization or user name. */
export const isGithubLogin = (value: string) => GITHUB_LOGIN.test(value);

/** A Google Cloud project id. */
export const isGcpProject = (value: string) => GCP_PROJECT.test(value);

const MAX_REGIONS = 40;

const MAX_SCOPE = 200;

const invalidTarget = () => new Error("invalid scan target");

function checked(values: readonly string[], valid: (value: string) => boolean) {
  const kept = [...new Set(values)].toSorted();

  if (kept.length > MAX_SCOPE || !kept.every(valid)) throw invalidTarget();

  return kept;
}

/**
 * The scanner's flags for the target, after every value is checked.
 * @throws Error when a value is not valid.
 */
export function targetArgs(target: ScanTarget): string[] {
  switch (target.provider) {
    case "aws": {
      const regions = [...new Set(target.regions)];

      if (
        !AWS_ACCOUNT.test(target.accountId) ||
        regions.length === 0 ||
        regions.length > MAX_REGIONS ||
        !regions.every(isAwsRegion)
      ) {
        throw invalidTarget();
      }

      return ["-f", ...regions.toSorted()];
    }

    case "gcp": {
      const projects = checked(target.projectIds, isGcpProject);

      return [
        "--credentials-file",
        CREDENTIAL_PATH,
        ...(projects.length > 0 ? ["--project-ids", ...projects] : []),
      ];
    }

    case "azure": {
      const subscriptions = checked(target.subscriptionIds, isGuid);

      return [
        "--sp-env-auth",
        ...(subscriptions.length > 0 ? ["--subscription-ids", ...subscriptions] : []),
      ];
    }

    case "m365":
      return ["--sp-env-auth"];

    case "github": {
      if (!isGithubLogin(target.organization)) throw invalidTarget();

      return ["--organization", target.organization];
    }
  }
}

/**
 * The hosts a target's scan may reach while Prowler runs. Every other host is denied, and after
 * the scan the sandbox reaches no host.
 * @throws Error for a target that is not valid.
 */
export function scanNetwork(target: ScanTarget): ScanNetwork {
  if (target.provider === "aws") return awsScanNetwork(target.accountId, target.regions);

  return { allow: [...PROVIDER_HOSTS[target.provider]] };
}

/** The variables the scanner reads, for one scan of each provider. */
export type ScanEnvironment =
  | {
      readonly AWS_ACCESS_KEY_ID: string;
      readonly AWS_SECRET_ACCESS_KEY: string;
      readonly AWS_SESSION_TOKEN: string;
      readonly AWS_DEFAULT_REGION: string;
    }
  | { readonly COMPAI_CREDENTIAL_FILE: string; readonly GOOGLE_APPLICATION_CREDENTIALS: string }
  | {
      readonly AZURE_TENANT_ID: string;
      readonly AZURE_CLIENT_ID: string;
      readonly AZURE_CLIENT_SECRET: string;
      readonly POWERSHELL_TELEMETRY_OPTOUT: string;
      readonly POWERSHELL_UPDATECHECK: string;
      readonly DOTNET_CLI_TELEMETRY_OPTOUT: string;
    }
  | { readonly GITHUB_PERSONAL_ACCESS_TOKEN: string };

/** PowerShell and .NET send no telemetry and check for no update. */
const POWERSHELL_QUIET = {
  POWERSHELL_TELEMETRY_OPTOUT: "1",
  POWERSHELL_UPDATECHECK: "Off",
  DOTNET_CLI_TELEMETRY_OPTOUT: "1",
} as const;

/**
 * The variables the scan command runs with: the credential, and for a key file its text in
 * `COMPAI_CREDENTIAL_FILE`, which the command writes to a private file and removes from its
 * environment before Prowler starts.
 * @throws Error when the credentials are for another provider.
 */
export function scanEnvironment(target: ScanTarget, credentials: ScanCredentials): ScanEnvironment {
  if (target.provider !== credentials.provider) {
    throw new Error("The scan's credentials are for another provider.");
  }

  switch (credentials.provider) {
    case "aws":
      return {
        AWS_ACCESS_KEY_ID: credentials.accessKeyId,
        AWS_SECRET_ACCESS_KEY: credentials.secretAccessKey,
        AWS_SESSION_TOKEN: credentials.sessionToken,
        AWS_DEFAULT_REGION:
          (target.provider === "aws" ? target.regions.toSorted()[0] : undefined) ?? "us-east-1",
      };
    case "gcp":
      return {
        COMPAI_CREDENTIAL_FILE: credentials.serviceAccountKey,
        GOOGLE_APPLICATION_CREDENTIALS: CREDENTIAL_PATH,
      };
    case "azure":
    case "m365":
      return {
        AZURE_TENANT_ID: credentials.tenantId,
        AZURE_CLIENT_ID: credentials.clientId,
        AZURE_CLIENT_SECRET: credentials.clientSecret,
        ...POWERSHELL_QUIET,
      };
    case "github":
      return { GITHUB_PERSONAL_ACCESS_TOKEN: credentials.token };
  }
}

/** The sandbox base a target's scan runs on. */
export const scanBaseOf = (target: ScanTarget): ScanBase => SCAN_BASE_BY_PROVIDER[target.provider];
