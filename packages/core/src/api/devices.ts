import { Schema } from "effect";
import { DeviceChecks, DeviceCheckStatus, DevicePlatform } from "../compliance/index.ts";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { ComplianceErrors, Time } from "./compliance-common.ts";
import { TxId } from "./record-endpoints.ts";
import { Authentication } from "./authentication.ts";

// ─── Devices (phase 4, spec 9.6, 11) ─────────────────────────────────────────────────────────
//
// A member's desktop app enrols their computer (ADR 0056): main sends the window a PKCE challenge,
// the window asks for an enrolment code with its session (`POST /api/devices/enrolments`) and
// hands it back, and main trades code and verifier for the device's own token
// (`POST /api/device-agent/enrolments`). From then on the app checks in with that token as a
// bearer credential (`DeviceAgentAuthentication`), never with a session.

/** A device as the shape syncs it, without its token hashes and check details. */
export const DeviceInfo = Schema.Struct({
  id: Schema.String,
  workspace_id: Schema.String,
  person_id: Schema.String,
  device_key: Schema.String,
  name: Schema.String,
  hostname: Schema.String,
  platform: DevicePlatform,
  os_version: Schema.String,
  hardware_model: Schema.NullOr(Schema.String),
  serial_number: Schema.NullOr(Schema.String),
  agent_version: Schema.NullOr(Schema.String),
  status: DeviceCheckStatus,
  checks: DeviceChecks,
  last_run_id: Schema.NullOr(Schema.String),
  last_check_in_at: Time,
  token_issued_at: Time,
  previous_token_expires_at: Time,
  removed_at: Time,
  removed_by_id: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String,
});

export type DeviceInfo = typeof DeviceInfo.Type;

export const ListDevices = Schema.Struct({
  person_id: Schema.optional(Schema.String),
  status: Schema.optional(DeviceCheckStatus),
  /** `true` includes removed devices. */
  removed: Schema.optional(Schema.Literals(["true", "false"])),
});

/** An S256 PKCE challenge: 43 base64url characters. */
export const StartDeviceEnrolment = Schema.Struct({
  code_challenge: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/)),
});

/** A one-time enrolment code for the caller's own person, which the desktop window hands to main. */
export const DeviceEnrolment = Schema.Struct({
  /** `de1_…`; works once, for `DEVICE_ENROLMENT_TTL_SECONDS`. */
  code: Schema.String,
  expires_at: Schema.String,
  /** The session's active workspace when the code was minted: the window checks it is its own. */
  workspace: Schema.Struct({ id: Schema.String, name: Schema.String }),
});

/**
 * Devices (spec 9.6). Any member lists devices and enrols one for themselves (`NotFound` when
 * they have no person row). The device's person, owners and admins remove one: the row stays,
 * its token ends, and `device.removed` follows.
 */
export class DevicesApi extends HttpApiGroup.make("devices")
  .add(
    HttpApiEndpoint.get("list", "/", {
      query: ListDevices,
      success: Schema.Array(DeviceInfo),
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.post("startEnrolment", "/enrolments", {
      payload: StartDeviceEnrolment,
      success: DeviceEnrolment,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.post("remove", "/:id/remove", {
      params: { id: Schema.String },
      success: TxId,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/devices") {}
