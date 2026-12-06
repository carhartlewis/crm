import {
  CompApi,
  CurrentDevice,
  DeviceAgentAuthentication,
  NotFound,
  Unauthorized,
} from "@comp/core/api";
import { Effect, Layer } from "effect";
import { HttpServerRequest } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { DesktopCaptures } from "../domains/browser-evidence/desktop/desktop-captures.ts";
import { Devices } from "../domains/devices/devices.ts";
import { bearerToken } from "../domains/devices/tokens.ts";
import { as } from "./actor.ts";

/**
 * The device endpoints (spec 9.6, 11): members list, enrol and remove devices with their session.
 * The desktop app's device checks enrol with a one-time code and the PKCE verifier, then check in
 * and read the device with its own token (`DeviceAgentAuthentication`), never with a session or a
 * cookie.
 */

export const DevicesHandlers = HttpApiBuilder.group(
  CompApi,
  "devices",
  Effect.fn(function* (handlers) {
    const devices = yield* Devices;

    return handlers
      .handle("list", ({ query }) => as((who) => devices.list(who, query)))
      .handle("startEnrolment", ({ payload }) => as((who) => devices.startEnrolment(who, payload)))
      .handle("remove", ({ params }) => as((who) => devices.remove(who, params.id)));
  }),
);

export const DeviceAgentHandlers = HttpApiBuilder.group(
  CompApi,
  "deviceAgent",
  Effect.fn(function* (handlers) {
    const devices = yield* Devices;
    const desktop = yield* DesktopCaptures;

    return handlers
      .handle("enrol", ({ payload }) => devices.enrol(payload))
      .handle("checkIn", ({ payload }) =>
        Effect.flatMap(CurrentDevice, (device) =>
          Effect.flatMap(devices.checkIn(device, payload), (answer) =>
            desktop.withJobs(device, answer),
          ),
        ),
      )
      .handle("me", () => Effect.flatMap(CurrentDevice, devices.me))
      .handle("captureResult", ({ params, payload }) =>
        Effect.flatMap(CurrentDevice, (device) =>
          desktop
            .complete(device, params.id, payload)
            .pipe(
              Effect.catchTag("DesktopJobNotFound", () =>
                Effect.fail(new NotFound({ message: "No capture job with that id." })),
              ),
            ),
        ),
      );
  }),
);

/**
 * Server side of `DeviceAgentAuthentication`: the `Authorization: Bearer da1_…` token, hashed and
 * looked up against the current or the replaced token, into `CurrentDevice`. A cookie never
 * counts.
 */
export const deviceAgentAuthenticationLayer = Layer.effect(
  DeviceAgentAuthentication,
  Effect.gen(function* () {
    const devices = yield* Devices;

    return DeviceAgentAuthentication.of((httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const token = bearerToken(request.headers["authorization"]);

        if (token === null) {
          return yield* new Unauthorized({ message: "Send the device token." });
        }

        const device = yield* devices.authenticate(token);

        return yield* httpEffect.pipe(Effect.provideService(CurrentDevice, device));
      }),
    );
  }),
);
