import { DateTime, Effect, Layer } from "effect";
import type { ScanCredentials, ScanTarget } from "../scans/scan-targets.ts";
import { type ScanSession, ScanSessionPort, ScanSessionUnavailable } from "../scans/sessions.ts";
import { ApiKeyChecker } from "./api-key-checker.ts";
import { gcpServiceAccount, githubAccount, microsoftApp } from "./api-keys.ts";
import { assumeForScan } from "./aws/aws-roles.ts";
import { AwsSts } from "./aws/aws-sts.ts";
import type { ScanSession as ConnectionScan } from "./connections.ts";
import { makeCredentialReads } from "./credential-reads.ts";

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
const KEY_SESSION_MINUTES = 70;

const credentialFailure = (code: "assume_failed" | "signed_out", message: string): ScanSession => ({
  ok: false,
  reason: "credentials",
  code,
  message,
});

const inactive = (message: string): ScanSession => ({ ok: false, reason: "inactive", message });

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

/**
 * The scans' `ScanSessionPort`, opened from connections' sealed credentials. It needs no scan
 * queue, so the scans can require it while `Connections` requires the scans' `ScanQueuePort`.
 * Requires `ConnectionStore`, `ConnectionSettings`, `AwsSts` and `ApiKeyChecker`.
 */
export const scanSessionsLayer = Layer.effect(
  ScanSessionPort,
  Effect.gen(function* () {
    const { scanSession } = yield* makeCredentialReads;
    const sts = yield* AwsSts;
    const apiKeys = yield* ApiKeyChecker;

    const open = Effect.fn("ScanSessions.open")(
      function* (connectionId: string) {
        const session = yield* scanSession(connectionId);

        if (!session) {
          return inactive(
            "This connection is paused, waiting for a reconnect, removed, or has no scan.",
          );
        }

        const { credential } = session;

        if (session.provider === "aws" && credential.kind === "aws-role") {
          const credentials = yield* assumeForScan(sts, credential.roleArn, credential.externalId);

          if (!credentials) {
            return credentialFailure(
              "assume_failed",
              "AWS refused the Comp AI role. Reconnect AWS to create the role again, or check that it still trusts Comp AI.",
            );
          }

          const opened: ScanSession = {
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

          return opened;
        }

        if (credential.kind === "api-key" && session.provider !== "aws") {
          const scan = apiKeyScan(session.provider, credential.values);

          if (!scan) {
            return session.provider === "googleworkspace"
              ? inactive("Comp AI can't scan Google Workspace accounts yet.")
              : credentialFailure(
                  "signed_out",
                  "The saved keys no longer fit this connection. Reconnect it with new keys.",
                );
          }

          // A provider that did not answer fails the scan; the next runs on time.
          const check = yield* apiKeys.check(session.integration, credential.values);

          if (!check.ok) {
            return credentialFailure(
              "signed_out",
              "The provider refused the saved keys. Reconnect with keys that still work.",
            );
          }

          const now = yield* DateTime.now;

          const opened: ScanSession = {
            ok: true,
            target: scan.target,
            credentials: scan.credentials,
            expiresAt: DateTime.toDate(DateTime.add(now, { minutes: KEY_SESSION_MINUTES })),
          };

          return opened;
        }

        return inactive(`Comp AI can't scan ${session.provider} accounts yet.`);
      },
      Effect.mapError((error) => new ScanSessionUnavailable({ message: error.message })),
    );

    return ScanSessionPort.of({ open });
  }),
);
