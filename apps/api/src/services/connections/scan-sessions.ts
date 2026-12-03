import type { ConnectionsService, ScanSession as ConnectionScan } from "../Connections.ts";
import type { ScanCredentials, ScanTarget } from "../scans/scan-targets.ts";
import type { ScanSession, ScanSessions } from "../scans/sessions.ts";
import { type ApiKeyChecker, gcpServiceAccount, githubAccount, microsoftApp } from "./api-keys.ts";
import { assumeForScan, type AwsSts } from "./aws.ts";

/**
 * A scan job's credentials (spec 9.1.5 steps 1 and 2), from the connection's sealed credential:
 *
 * - `aws-role`: an hour of the role with the API's own principal and the external id, through
 *   `assumeForScan`. A refused assume is a credential failure.
 * - `api-key` (Google Cloud, Azure, Microsoft 365, GitHub): the stored key, for this job only,
 *   after one read call (`ApiKeyChecker`) that checks the provider still takes it. A refused key,
 *   or values the provider cannot use, is a credential failure.
 *
 * A credential failure is what the scan turns into Needs reconnect. The credentials go to the
 * sandbox command's environment only.
 */

/** A key that does not expire gets the scan's hour, its reserve and room to start. */
const KEY_SESSION_MS = 70 * 60_000;

export interface ScanSessionOptions {
  /** Checks an `api-key` connection's values before its scan; without it the scan trusts them. */
  readonly apiKeys?: ApiKeyChecker;
  readonly now?: () => number;
}

const credentialFailure = (code: "assume_failed" | "signed_out", message: string): ScanSession => ({
  ok: false,
  reason: "credentials",
  code,
  message,
});

/** The target and credentials of an `api-key` connection, or null when its values do not fit. */
export function apiKeyScan(
  provider: ConnectionScan["provider"],
  values: Readonly<Record<string, string>>,
): { readonly target: ScanTarget; readonly credentials: ScanCredentials } | null {
  switch (provider) {
    case "gcp": {
      const account = gcpServiceAccount(values);

      return account
        ? {
            target: { provider: "gcp", projectIds: [] },
            credentials: { provider: "gcp", serviceAccountKey: account.json },
          }
        : null;
    }

    case "azure":
    case "m365": {
      const app = microsoftApp(values);

      if (!app) return null;

      return {
        target: provider === "azure" ? { provider, subscriptionIds: [] } : { provider },
        credentials: { provider, ...app },
      };
    }

    case "github": {
      const account = githubAccount(values);

      return account
        ? {
            target: { provider: "github", organization: account.organization },
            credentials: { provider: "github", token: account.token },
          }
        : null;
    }

    default:
      return null;
  }
}

export function connectionScanSessions(
  connections: Pick<ConnectionsService, "scanSession">,
  sts: AwsSts,
  options: ScanSessionOptions = {},
): ScanSessions {
  const now = options.now ?? Date.now;

  return {
    open: async (connectionId): Promise<ScanSession> => {
      const session = await connections.scanSession(connectionId);

      if (!session) {
        return {
          ok: false,
          reason: "inactive",
          message: "This connection is paused, waiting for a reconnect, removed, or has no scan.",
        };
      }

      const { credential } = session;

      if (session.provider === "aws" && credential.kind === "aws-role") {
        const credentials = await assumeForScan(sts, credential.roleArn, credential.externalId);

        if (!credentials) {
          return credentialFailure(
            "assume_failed",
            "AWS refused the Comp AI role. Reconnect AWS to create the role again, or check that it still trusts Comp AI.",
          );
        }

        return {
          ok: true,
          target: { provider: "aws", accountId: session.accountKey, regions: [] },
          credentials: {
            provider: "aws",
            accessKeyId: credentials.accessKeyId,
            secretAccessKey: credentials.secretAccessKey,
            sessionToken: credentials.sessionToken,
          },
          expiresAt: credentials.expiresAt,
        };
      }

      if (credential.kind === "api-key" && session.provider !== "aws") {
        const scan = apiKeyScan(session.provider, credential.values);

        if (!scan) {
          return session.provider === "googleworkspace"
            ? {
                ok: false,
                reason: "inactive",
                message: "Comp AI can't scan Google Workspace accounts yet.",
              }
            : credentialFailure(
                "signed_out",
                "The saved keys no longer fit this connection. Reconnect it with new keys.",
              );
        }

        // Throws when the provider did not answer: the scan fails and the next runs on time.
        const check = options.apiKeys
          ? await options.apiKeys.check(session.integration, credential.values)
          : null;

        if (check && !check.ok) {
          return credentialFailure(
            "signed_out",
            "The provider refused the saved keys. Reconnect with keys that still work.",
          );
        }

        return {
          ok: true,
          target: scan.target,
          credentials: scan.credentials,
          expiresAt: new Date(now() + KEY_SESSION_MS),
        };
      }

      return {
        ok: false,
        reason: "inactive",
        message: `Comp AI can't scan ${session.provider} accounts yet.`,
      };
    },
  };
}
