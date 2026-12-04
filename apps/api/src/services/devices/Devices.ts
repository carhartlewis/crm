import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "../compliance/ComplianceKit.ts";
import { Kv } from "../Kv.ts";
import { type DevicesService, makeDevices } from "./devices-core.ts";

/** Devices as an Effect service (spec 9.6): the member endpoints and the device agent's. */
export class Devices extends Context.Service<Devices, DevicesService>()(
  "@comp/api/services/devices/Devices",
) {
  static readonly layer = Layer.effect(
    Devices,
    Effect.gen(function* () {
      const kit = yield* ComplianceKit;
      const kv = yield* Kv;

      return makeDevices({ ...kit, kv });
    }),
  ).pipe(Layer.provide([ComplianceKit.layer, Kv.layer]));
}
