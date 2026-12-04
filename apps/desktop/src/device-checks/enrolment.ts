import { DeviceEnrolled, type EnrolDevice } from "@comp/core/api";
import { Option, Schema } from "effect";
import type { Fetch } from "./reporter.ts";
import { API_ROUTES, REQUEST_TIMEOUT_MS } from "./shared/constants.ts";
import { thrownMessage } from "./shared/errors.ts";
import type { DeviceInfo, StoredDevice } from "./shared/types.ts";

/**
 * The last step of enrolment (ADR 0056): main trades the one-time code the window got for its
 * challenge, with the PKCE verifier that never left main, for this device's `da1_` token.
 */

/** The device as enrolment describes it, with the hardware id it must have. */
export type DeviceFacts = Omit<DeviceInfo, "hardwareUuid"> & { readonly hardwareUuid: string };

export type RedeemOutcome =
  | {
      readonly status: "enrolled";
      /** The workspace the API enrolled the device in; main keeps the token only for it. */
      readonly workspaceId: string;
      readonly device: StoredDevice;
    }
  | { readonly status: "failed"; readonly message: string };

const decodeEnrolled = Schema.decodeUnknownOption(DeviceEnrolled);

/** The wire body: every field that leaves is named here. */
export function enrolBody(input: {
  readonly code: string;
  readonly verifier: string;
  readonly facts: DeviceFacts;
  readonly appVersion: string;
}): typeof EnrolDevice.Type {
  const { facts } = input;

  // Optional facts a probe could not read are left out: JSON drops undefined.
  return {
    code: input.code,
    code_verifier: input.verifier,
    device: {
      device_key: facts.hardwareUuid,
      name: facts.name,
      hostname: facts.hostname,
      platform: facts.platform,
      os_version: facts.osVersion,
      hardware_model: facts.hardwareModel,
      serial_number: facts.serialNumber,
      agent_version: input.appVersion,
    },
  };
}

export async function redeemEnrolment(
  deps: { readonly fetch: Fetch; readonly apiUrl: string; readonly timeoutMs?: number },
  body: typeof EnrolDevice.Type,
): Promise<RedeemOutcome> {
  try {
    const response = await deps.fetch(new URL(API_ROUTES.ENROL, deps.apiUrl).toString(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(deps.timeoutMs ?? REQUEST_TIMEOUT_MS),
    });

    const enrolled = response.ok
      ? Option.getOrNull(decodeEnrolled(await response.json().catch(() => null)))
      : null;

    if (enrolled === null) {
      return { status: "failed", message: `Enrolment was refused (${response.status}).` };
    }

    return {
      status: "enrolled",
      workspaceId: enrolled.workspace.id,
      device: {
        deviceId: enrolled.device_id,
        token: enrolled.token,
        expectedChecks: [...enrolled.expected_checks],
      },
    };
  } catch (error) {
    return { status: "failed", message: thrownMessage(error) };
  }
}
