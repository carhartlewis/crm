import type { ConnectionLostCode } from "@comp/core/compliance";
import { Context, type Effect } from "effect";
import type { ScanSessionUnavailable } from "./errors.ts";
import type { ScanCredentials, ScanTarget } from "./scan-targets.ts";

/**
 * What a scan needs from `Connections` (spec 9.1.5 steps 1 and 2): `Connections.scanSession`
 * checks that the connection is active and has a `scan` capability, opens its sealed
 * credentials, and returns short-lived ones for this job only. For `aws-role` it assumes the role
 * with the API's own principal and the external id for 3600 s, with the read-only session
 * policies and the session name `comp-vendor-scan`, and checks again that the external id is
 * required and the account is not the platform's. For `api-key` entries (Google Cloud, Azure,
 * Microsoft 365, GitHub) it uses the stored key for this job only, after one read call that checks
 * the provider still takes it. Credentials never reach the job's data, a log or the store.
 */

export type ScanSession =
  | {
      readonly ok: true;
      /** What to scan. An AWS target with no regions scans the scans' default regions. */
      readonly target: ScanTarget;
      readonly credentials: ScanCredentials;
      /** When the credentials stop working; a key that does not expire gets the scan's hour. */
      readonly expiresAt: Date;
    }
  /** Paused, waiting for a reconnect, removed, or without a scan: nothing to do. */
  | { readonly ok: false; readonly reason: "inactive"; readonly message: string }
  /** AWS or the provider refused the credentials: the connection needs a reconnect. */
  | {
      readonly ok: false;
      readonly reason: "credentials";
      readonly code: ConnectionLostCode;
      readonly message: string;
    };

export interface ScanSessions {
  /** Fails when the provider did not answer; the scan fails and the next runs on time. */
  readonly open: (connectionId: string) => Effect.Effect<ScanSession, ScanSessionUnavailable>;
}

export class ScanSessionPort extends Context.Service<ScanSessionPort, ScanSessions>()(
  "@comp/api/scans/ScanSessionPort",
) {}

export { ScanSessionUnavailable } from "./errors.ts";
