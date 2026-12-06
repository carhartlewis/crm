import { Context, Schema } from "effect";
import {
  DEVICE_REPORTABLE_CHECK_KINDS,
  DeviceAgentReason,
  DeviceCheckKind,
  DeviceCheckResult,
  DeviceCheckStatus,
  DevicePlatform,
  DeviceReportableCheckKind,
} from "../compliance/index.ts";
import { HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware } from "effect/http-api";
import { Invalid, NotFound, Unauthorized } from "./errors.ts";
import { agentText, NO_NUL } from "./agent-text.ts";
import { PageReading } from "../evidence-capture/index.ts";

/** The device a valid agent token names, after its workspace membership was checked. */
export class CurrentDevice extends Context.Service<
  CurrentDevice,
  {
    readonly deviceId: string;
    readonly workspaceId: string;
    readonly personId: string;
    /** The token is the one a rotation replaced: the check-in hands out a new one again. */
    readonly viaPreviousToken: boolean;
  }
>()("@comp/core/api/CurrentDevice") {}

/**
 * Resolves the agent's `Authorization: Bearer da1_…` token into `CurrentDevice`, or fails with
 * 401: an unknown, rotated-out, or removed device's token, or one whose person left the
 * workspace.
 */
export class DeviceAgentAuthentication extends HttpApiMiddleware.Service<
  DeviceAgentAuthentication,
  { provides: CurrentDevice; requires: never }
>()("@comp/core/api/DeviceAgentAuthentication", { error: Unauthorized }) {}

/** The facts the agent reports when it enrols. A Mac must send its hardware UUID as `device_key`. */
export const DeviceFacts = Schema.Struct({
  /** The hardware UUID on macOS; the platform's stable hardware id elsewhere. */
  device_key: agentText(255),
  name: agentText(200),
  hostname: agentText(255),
  platform: DevicePlatform,
  os_version: agentText(255),
  hardware_model: Schema.optional(agentText(200)),
  serial_number: Schema.optional(agentText(200)),
  agent_version: agentText(100),
});

export type DeviceFacts = typeof DeviceFacts.Type;

export const EnrolDevice = Schema.Struct({
  code: Schema.String.check(Schema.isBetweenLength(1, 2048)),
  /** The PKCE verifier: 43 to 128 characters of its alphabet. */
  code_verifier: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9\-._~]{43,128}$/)),
  device: DeviceFacts,
});

/** The agent's token, shown once; the API keeps only its hash. */
export const DeviceEnrolled = Schema.Struct({
  token: Schema.String,
  device_id: Schema.String,
  /** The checks the API expects on every check-in from this device. */
  expected_checks: Schema.Array(DeviceCheckKind),
  /** The workspace the device reports to: the app keeps the token only for that workspace. */
  workspace: Schema.Struct({ id: Schema.String, name: Schema.String }),
  person: Schema.Struct({ name: Schema.String }),
});

/** What a check read: the evidence its verdict rests on, such as `fdesetup status`. */
export const DeviceCheckEvidence = Schema.Struct({
  command: agentText(100),
  exit_code: Schema.NullOr(Schema.Int),
  stdout: Schema.String.check(Schema.isMaxLength(2000), Schema.isPattern(NO_NUL)),
  stderr: Schema.optional(Schema.String.check(Schema.isMaxLength(1000), Schema.isPattern(NO_NUL))),
  duration_ms: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 600_000 })),
});

/** One check the agent ran. The API confirms the status against the evidence. */
export const DeviceCheckClaim = Schema.Struct({
  kind: DeviceReportableCheckKind,
  status: DeviceCheckStatus,
  observed_at: Schema.String,
  evidence: DeviceCheckEvidence,
  reason: Schema.optional(DeviceAgentReason),
});

export type DeviceCheckClaim = typeof DeviceCheckClaim.Type;

export const DeviceCheckIn = Schema.Struct({
  /** The agent's id for this run (a UUID): a retried check-in records nothing new. */
  run_id: Schema.String.check(Schema.isUUID()),
  agent_version: agentText(100),
  os_version: Schema.optional(agentText(255)),
  /** Each kind at most once. */
  checks: Schema.Array(DeviceCheckClaim).check(
    Schema.isMaxLength(DEVICE_REPORTABLE_CHECK_KINDS.length),
    Schema.makeFilter(
      (checks: ReadonlyArray<DeviceCheckClaim>) =>
        new Set(checks.map((check) => check.kind)).size === checks.length ||
        "A check-in may report each check once.",
    ),
  ),
});

export type DeviceCheckIn = typeof DeviceCheckIn.Type;

/** One stored check as the agent sees it back. */
export const DeviceCheckOutcome = Schema.Struct({
  kind: DeviceCheckKind,
  ...DeviceCheckResult.fields,
});

/**
 * A scheduled capture for this computer's member to run in their desktop app (ADR 0058): a
 * sign-in whose site binds its session to the device that signed in.
 */
export const DesktopCaptureJob = Schema.Struct({
  id: Schema.String,
  url: Schema.String,
  /** The sign-in's sites: the page must stay on them. */
  sites: Schema.Array(Schema.String),
  expect_text: Schema.NullOr(Schema.String),
  account: Schema.NullOr(Schema.String),
  full_page: Schema.Boolean,
  /** The sign-in it uses, so the app can ask its owner to sign in again (ADR 0061). */
  signin_id: Schema.optional(Schema.String),
  signin_label: Schema.optional(Schema.String),
});

export type DesktopCaptureJob = typeof DesktopCaptureJob.Type;

/**
 * The API's answer to a desktop capture result. `retry` keeps the job queued; its `reason` says
 * why: the page needs a sign-in (`signin`, the app asks its person to sign in) or the agent
 * could not judge it yet (`judge`).
 */
export const DesktopCaptureAnswer = Schema.Struct({
  status: Schema.Literals(["done", "failed", "retry"]),
  reason: Schema.optional(Schema.Literals(["signin", "judge"])),
});

export type DesktopCaptureAnswer = typeof DesktopCaptureAnswer.Type;

/**
 * What the desktop app saw for a job: the page as it read it from the browser, the PNG, and its
 * reading (ADR 0061). The API asks the agent to judge the reading and never keeps it; the capture
 * keeps only the text's hash. `shows_expected` and `shows_account` are what an app without the
 * reading sent: the judge reads them as hints.
 */
export const DesktopCaptureResult = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    png: Schema.String.check(Schema.isMaxLength(30_000_000)),
    url: Schema.String.check(Schema.isMaxLength(4096)),
    title: Schema.String.check(Schema.isMaxLength(500)),
    captured_at: Schema.String,
    viewport: Schema.Struct({
      width: Schema.Number,
      height: Schema.Number,
      device_scale: Schema.Number,
    }),
    user_agent: Schema.String.check(Schema.isMaxLength(512)),
    text_sha256: Schema.NullOr(Schema.String),
    shows_expected: Schema.Boolean,
    shows_account: Schema.Boolean,
    reading: Schema.optional(PageReading),
  }),
  Schema.Struct({
    ok: Schema.Literal(false),
    stage: Schema.Literals(["open", "capture"]),
    error: Schema.String.check(Schema.isMaxLength(300)),
  }),
]);

export type DesktopCaptureResult = typeof DesktopCaptureResult.Type;

export const DeviceCheckedIn = Schema.Struct({
  device_id: Schema.String,
  status: DeviceCheckStatus,
  checks: Schema.Array(DeviceCheckOutcome),
  next_check_in_seconds: Schema.Int,
  /** The oldest agent version the API accepts; an older agent updates now. */
  minimum_agent_version: Schema.optional(Schema.String),
  /** A new token when the current one is old; the old one works for a grace period. */
  token: Schema.optional(Schema.String),
  expected_checks: Schema.Array(DeviceCheckKind),
  /** Scheduled captures for this computer's member to run now (ADR 0058). */
  capture_jobs: Schema.optional(Schema.Array(DesktopCaptureJob)),
});

export type DeviceCheckedIn = typeof DeviceCheckedIn.Type;

/** What the agent shows its person: the device, its workspace and its newest checks. */
export const DeviceAgentMe = Schema.Struct({
  device: Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    hostname: Schema.String,
    platform: DevicePlatform,
    os_version: Schema.String,
    agent_version: Schema.NullOr(Schema.String),
  }),
  workspace: Schema.Struct({ name: Schema.String }),
  person: Schema.Struct({ name: Schema.String }),
  status: DeviceCheckStatus,
  checks: Schema.Array(DeviceCheckOutcome),
});

/**
 * The device agent's own endpoints. Enrolment takes the one-time code and the PKCE verifier as
 * its credential; check-ins and `me` take the agent's token (`DeviceAgentAuthentication`). A
 * check-in replaces the device's checks with the whole expected set, writes its person's
 * `device` check, and records `device.checked` with `DEDUPE_KEYS.deviceCheckIn`.
 */
export class DeviceAgentApi extends HttpApiGroup.make("deviceAgent")
  .add(
    HttpApiEndpoint.post("enrol", "/enrolments", {
      payload: EnrolDevice,
      success: DeviceEnrolled,
      error: [Unauthorized, Invalid],
    }),
    HttpApiEndpoint.post("checkIn", "/check-ins", {
      payload: DeviceCheckIn,
      success: DeviceCheckedIn,
      error: [Invalid],
    }).middleware(DeviceAgentAuthentication),
    HttpApiEndpoint.get("me", "/me", {
      success: DeviceAgentMe,
    }).middleware(DeviceAgentAuthentication),
    HttpApiEndpoint.post("captureResult", "/capture-jobs/:id", {
      params: { id: Schema.String },
      payload: DesktopCaptureResult,
      success: DesktopCaptureAnswer,
      error: [Invalid, NotFound],
    }).middleware(DeviceAgentAuthentication),
  )
  .prefix("/device-agent") {}
