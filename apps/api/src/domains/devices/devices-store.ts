import type {
  DeviceAgentMe,
  DeviceCheckedIn,
  DeviceCheckIn,
  DeviceEnrolled,
  DeviceEnrolment,
  DeviceInfo,
  EnrolDevice,
  ListDevices,
  StartDeviceEnrolment,
} from "@comp/core/api";
import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "../compliance/compliance-kit.ts";
import type { StoreCall, WriteCall } from "../compliance/context.ts";
import type { Actor } from "../records/record-writes.ts";
import type { StoreError } from "../../platform/failures.ts";
import { Kv } from "../../platform/kv.ts";
import type { AgentDevice } from "./devices.ts";
import { pgDevicesStore } from "./devices-store-pg.ts";
import type { Enrolment } from "./enrolment-codes-adapter.ts";

type Call<A> = Effect.Effect<A, StoreError>;

/**
 * The port for devices (spec 9.6): the members' reads and writes in one compliance transaction
 * each, the enrolment codes in KV, and the agent's enrolment, token and check-in rows. Times
 * come from the service's `Clock`.
 */
export interface DevicesStoreService {
  readonly list: (actor: Actor, query: typeof ListDevices.Type) => StoreCall<readonly DeviceInfo[]>;
  /** A one-time code for the caller's own person. */
  readonly startEnrolment: (
    actor: Actor,
    input: typeof StartDeviceEnrolment.Type,
  ) => StoreCall<typeof DeviceEnrolment.Type>;
  readonly remove: (actor: Actor, id: string) => WriteCall<void>;
  /** Takes a code once: its enrolment when the verifier matches its challenge, else null. */
  readonly redeemCode: (code: string, verifier: string) => Call<Enrolment | null>;
  /** The enrolled device and its new token; null when the enrolment's person may not enrol. */
  readonly enrol: (
    enrolment: Enrolment,
    facts: (typeof EnrolDevice.Type)["device"],
    now: Date,
  ) => Call<typeof DeviceEnrolled.Type | null>;
  /** The device a token's hash names, or null. */
  readonly authenticate: (tokenHash: string, now: Date) => Call<AgentDevice | null>;
  readonly checkIn: (device: AgentDevice, input: DeviceCheckIn, now: Date) => Call<DeviceCheckedIn>;
  readonly me: (device: AgentDevice) => Call<typeof DeviceAgentMe.Type>;
}

export class DevicesStore extends Context.Service<DevicesStore, DevicesStoreService>()(
  "@comp/api/devices/DevicesStore",
) {
  /** The Postgres adapter with enrolment codes in KV; needs `ComplianceKit` and `Kv`. */
  static readonly layer = Layer.effect(
    DevicesStore,
    Effect.gen(function* () {
      return pgDevicesStore(yield* ComplianceKit, yield* Kv);
    }),
  );
}
