import { type DeviceCheckClaim, type DeviceCheckIn, DeviceCheckedIn } from "@comp/core/api";
import {
  DEVICE_REPORTABLE_CHECK_KINDS,
  type DeviceReportableCheckKind,
} from "@comp/core/compliance";
import { Option, Schema } from "effect";
import { API_ROUTES, REQUEST_TIMEOUT_MS } from "./shared/constants.ts";
import { thrownMessage } from "./shared/errors.ts";
import type { CheckResult } from "./shared/types.ts";

/**
 * The check-in: the app's results on the wire (`DeviceCheckIn`), sent with its token as a
 * bearer credential. Every field that leaves is named here. A retry of one check-in reuses its
 * `run_id`, so the API records it once. The API judges `os_up_to_date` itself, so the app never
 * sends it.
 */

const isReportable = (type: string): type is DeviceReportableCheckKind =>
  DEVICE_REPORTABLE_CHECK_KINDS.some((kind) => kind === type);

function toClaim(result: CheckResult & { checkType: DeviceReportableCheckKind }): DeviceCheckClaim {
  const claim: DeviceCheckClaim = {
    kind: result.checkType,
    status: result.status,
    observed_at: result.observedAt,
    evidence: {
      command: result.evidence.command,
      exit_code: result.evidence.exitCode,
      // Postgres text cannot hold a NUL byte.
      stdout: result.evidence.stdout.replaceAll("\0", ""),
      stderr: result.evidence.stderr.replaceAll("\0", ""),
      duration_ms: result.evidence.durationMs,
    },
  };

  return result.reason === undefined ? claim : { ...claim, reason: result.reason };
}

/** The wire body of one check-in; NUL bytes, which Postgres text refuses, are dropped. */
export function toCheckIn(input: {
  readonly runId: string;
  readonly agentVersion: string;
  readonly osVersion: string | undefined;
  readonly results: readonly CheckResult[];
}): DeviceCheckIn {
  const seen = new Set<string>();
  const checks: DeviceCheckClaim[] = [];

  for (const result of input.results) {
    const type = result.checkType;

    if (!isReportable(type) || seen.has(type)) continue;

    seen.add(type);
    checks.push(toClaim({ ...result, checkType: type }));
  }

  const body: DeviceCheckIn = { run_id: input.runId, agent_version: input.agentVersion, checks };

  const os = input.osVersion?.trim();

  return os ? { ...body, os_version: os } : body;
}

export type CheckInOutcome =
  | { readonly kind: "delivered"; readonly answer: DeviceCheckedIn }
  /** The token is not valid any more: the device was removed, or its person left. */
  | { readonly kind: "unauthorized" }
  /** The API refused the body; sending it again changes nothing. */
  | { readonly kind: "rejected"; readonly httpStatus: number; readonly message: string }
  /** The network or the API failed; the same check-in may be sent again. */
  | { readonly kind: "retry"; readonly httpStatus: number | null; readonly message: string };

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const decodeAnswer = Schema.decodeUnknownOption(DeviceCheckedIn);

export async function sendCheckIn(
  deps: { readonly fetch: Fetch; readonly apiUrl: string; readonly timeoutMs?: number },
  token: string,
  body: DeviceCheckIn,
  /** Aborts the check-in, as a sign-out does. */
  cancel?: AbortSignal,
): Promise<CheckInOutcome> {
  const timeout = AbortSignal.timeout(deps.timeoutMs ?? REQUEST_TIMEOUT_MS);
  let response: Response;

  try {
    response = await deps.fetch(new URL(API_ROUTES.CHECK_INS, deps.apiUrl).toString(), {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: cancel ? AbortSignal.any([timeout, cancel]) : timeout,
    });
  } catch (error) {
    return { kind: "retry", httpStatus: null, message: thrownMessage(error) };
  }

  if (response.status === 401) return { kind: "unauthorized" };

  if (response.status >= 500 || response.status === 429) {
    return { kind: "retry", httpStatus: response.status, message: "The API is not answering." };
  }

  if (!response.ok) {
    return {
      kind: "rejected",
      httpStatus: response.status,
      message: "The API refused this check-in.",
    };
  }

  const answer = Option.getOrNull(decodeAnswer(await response.json().catch(() => null)));

  return answer
    ? { kind: "delivered", answer }
    : { kind: "retry", httpStatus: response.status, message: "The API's answer was unreadable." };
}
