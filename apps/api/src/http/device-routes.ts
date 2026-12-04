import {
  CompApi,
  CurrentDevice,
  CurrentSession,
  CurrentUser,
  DeviceAgentAuthentication,
  NotFound,
  Unauthorized,
} from "@comp/core/api";
import { Effect, Layer } from "effect";
import { HttpServerRequest } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { DesktopCaptures } from "../services/browser-evidence/desktop-captures-live.ts";
import { DesktopJobNotFound } from "../services/browser-evidence/desktop-jobs.ts";
import { Devices } from "../services/devices/Devices.ts";
import { bearerToken } from "../services/devices/tokens.ts";
import type { Actor } from "../services/record-writes.ts";

/**
 * The device endpoints (spec 9.6, 11): members list, enrol and remove devices with their session.
 * The desktop app's device checks enrol with a one-time code and the PKCE verifier, then check in
 * and read the device with its own token (`DeviceAgentAuthentication`), never with a session or a
 * cookie.
 */

const actor = Effect.gen(function* () {
  const user = yield* CurrentUser;
  const session = yield* CurrentSession;

  return { userId: user.id, activeWorkspaceId: session.activeWorkspaceId } satisfies Actor;
});

const as = <A, E, R>(fn: (who: Actor) => Effect.Effect<A, E, R>) => Effect.flatMap(actor, fn);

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
            // The member's scheduled captures that run on this computer (ADR 0058). A failed
            // lookup never fails the check-in: the jobs come with the next one.
            Effect.tryPromise(() => desktop.jobsFor(device)).pipe(
              Effect.catch((cause) =>
                Effect.logWarning("desktop captures: jobs lookup failed", cause).pipe(
                  Effect.as([]),
                ),
              ),
              Effect.map((jobs) => (jobs.length > 0 ? { ...answer, capture_jobs: jobs } : answer)),
            ),
          ),
        ),
      )
      .handle("me", () => Effect.flatMap(CurrentDevice, devices.me))
      .handle("captureResult", ({ params, payload }) =>
        Effect.flatMap(CurrentDevice, (device) =>
          Effect.tryPromise({
            try: () => desktop.complete(device, params.id, payload),
            catch: (cause) => cause,
          }).pipe(
            Effect.map((status) => ({ status: status === "pending" ? "failed" : status })),
            Effect.catch((cause) =>
              cause instanceof DesktopJobNotFound
                ? Effect.fail(new NotFound({ message: "No capture job with that id." }))
                : Effect.die(cause),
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
export const DeviceAgentAuthenticationLive = Layer.effect(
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
