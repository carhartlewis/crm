import {
  type DeviceAgentMe,
  type DeviceCheckedIn,
  type DeviceCheckIn,
  type DeviceEnrolled,
  type DeviceEnrolment,
  type DeviceInfo,
  type EnrolDevice,
  type Invalid,
  type ListDevices,
  type StartDeviceEnrolment,
  Unauthorized,
} from "@comp/core/api";
import { Context, DateTime, Effect, Layer } from "effect";
import { type ComplianceError, txidOf } from "../compliance/context.ts";
import type { Actor } from "../records/record-writes.ts";
import { dieOnStoreError } from "../../platform/failures.ts";
import { DevicesStore } from "./devices-store.ts";
import { hashSecret } from "./tokens.ts";

/**
 * Devices (spec 9.6, 11, 12). Members list devices, enrol their own and remove one; the agent
 * enrols with a one-time code and its PKCE verifier, then checks in with its token. A check-in
 * replaces the device's checks with the whole expected set, writes its person's `device` check
 * and records `device.checked` once per run; a removal ends the token and records
 * `device.removed`. The hub derives the fleet signals and tasks from these rows.
 */

/** The device a valid agent token names (`CurrentDevice`). */
export interface AgentDevice {
  readonly deviceId: string;
  readonly workspaceId: string;
  readonly personId: string;
  /** The request came with the token a rotation replaced: the agent never got the new one. */
  readonly viaPreviousToken: boolean;
}

export interface DevicesService {
  readonly list: (
    actor: Actor,
    query: typeof ListDevices.Type,
  ) => Effect.Effect<readonly DeviceInfo[], ComplianceError>;
  readonly startEnrolment: (
    actor: Actor,
    input: typeof StartDeviceEnrolment.Type,
  ) => Effect.Effect<typeof DeviceEnrolment.Type, ComplianceError>;
  readonly remove: (actor: Actor, id: string) => Effect.Effect<{ txid: number }, ComplianceError>;
  readonly enrol: (
    input: typeof EnrolDevice.Type,
  ) => Effect.Effect<typeof DeviceEnrolled.Type, Unauthorized | Invalid>;
  readonly authenticate: (token: string) => Effect.Effect<AgentDevice, Unauthorized>;
  readonly checkIn: (device: AgentDevice, input: DeviceCheckIn) => Effect.Effect<DeviceCheckedIn>;
  readonly me: (device: AgentDevice) => Effect.Effect<typeof DeviceAgentMe.Type>;
}

const INVALID_TOKEN = "The device credential is not valid. Connect this device again.";
const INVALID_CODE = "The enrolment code is not valid. Start the connection again.";

/** Devices as an Effect service: the member endpoints and the device agent's. */
export class Devices extends Context.Service<Devices, DevicesService>()(
  "@comp/api/devices/Devices",
) {
  /** Needs `DevicesStore`. */
  static readonly layer = Layer.effect(
    Devices,
    Effect.gen(function* () {
      const store = yield* DevicesStore;

      const list = Effect.fn("Devices.list")(function* (
        actor: Actor,
        query: typeof ListDevices.Type,
      ) {
        return yield* store.list(actor, query);
      }, dieOnStoreError);

      const startEnrolment = Effect.fn("Devices.startEnrolment")(function* (
        actor: Actor,
        input: typeof StartDeviceEnrolment.Type,
      ) {
        return yield* store.startEnrolment(actor, input);
      }, dieOnStoreError);

      const remove = Effect.fn("Devices.remove")(function* (actor: Actor, id: string) {
        return txidOf(yield* store.remove(actor, id));
      }, dieOnStoreError);

      const enrol = Effect.fn("Devices.enrol")(function* (input: typeof EnrolDevice.Type) {
        const enrolment = yield* store.redeemCode(input.code, input.code_verifier);

        if (enrolment === null) return yield* new Unauthorized({ message: INVALID_CODE });

        const enrolled = yield* store.enrol(enrolment, input.device, yield* DateTime.nowAsDate);

        if (enrolled === null) return yield* new Unauthorized({ message: INVALID_CODE });

        return enrolled;
      }, dieOnStoreError);

      const authenticate = Effect.fn("Devices.authenticate")(function* (token: string) {
        const device = yield* store.authenticate(hashSecret(token), yield* DateTime.nowAsDate);

        if (device === null) return yield* new Unauthorized({ message: INVALID_TOKEN });

        return device;
      }, dieOnStoreError);

      const checkIn = Effect.fn("Devices.checkIn")(function* (
        device: AgentDevice,
        input: DeviceCheckIn,
      ) {
        return yield* store.checkIn(device, input, yield* DateTime.nowAsDate);
      }, dieOnStoreError);

      const me = Effect.fn("Devices.me")(function* (device: AgentDevice) {
        return yield* store.me(device);
      }, dieOnStoreError);

      return Devices.of({ list, startEnrolment, remove, enrol, authenticate, checkIn, me });
    }),
  );
}
