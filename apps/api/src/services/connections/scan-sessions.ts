import type { ConnectionsService } from "../Connections.ts";
import type { ScanSession, ScanSessions } from "../scans/sessions.ts";
import { assumeForScan, type AwsSts } from "./aws.ts";

/**
 * A scan job's credentials (spec 9.1.5 steps 1 and 2), from the connection's sealed credential:
 * for `aws-role`, an hour of the role with the API's own principal and the external id, through
 * `assumeForScan`. A refused assume is a credential failure, which the scan turns into Needs
 * reconnect. The credentials go to the sandbox command's environment only.
 */
export function connectionScanSessions(
  connections: Pick<ConnectionsService, "scanSession">,
  sts: AwsSts,
): ScanSessions {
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

      if (session.provider !== "aws" || session.credential.kind !== "aws-role") {
        return {
          ok: false,
          reason: "inactive",
          message: `Comp AI can't scan ${session.provider} accounts yet.`,
        };
      }

      const { roleArn, externalId } = session.credential;
      const credentials = await assumeForScan(sts, roleArn, externalId);

      if (!credentials) {
        return {
          ok: false,
          reason: "credentials",
          code: "assume_failed",
          message:
            "AWS refused the Comp AI role. Reconnect AWS to create the role again, or check that it still trusts Comp AI.",
        };
      }

      return {
        ok: true,
        provider: "aws",
        accountId: session.accountKey,
        credentials: {
          accessKeyId: credentials.accessKeyId,
          secretAccessKey: credentials.secretAccessKey,
          sessionToken: credentials.sessionToken,
        },
        expiresAt: credentials.expiresAt,
      };
    },
  };
}
