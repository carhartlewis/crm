import { CompApi } from "@comp/core/api";
import {
  MAX_TRACKING_BODY,
  parseCollect,
  parseIdentify,
  TRACKING_COLLECT_PATH,
  TRACKING_IDENTIFY_PATH,
  TRACKING_SCRIPT_PATH,
} from "@comp/core/tracking";
import { Effect, Layer } from "effect";
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { badRequest, type PublicOutcome, Tracking } from "../domains/tracking/tracking.ts";
import { requestIp } from "./client-ip.ts";
import { TRACKING_SCRIPT } from "./tracking-script.ts";
import { actor } from "./actor.ts";

/** Members' tracking endpoints (`TrackingApi`): settings and per-record website activity. */
export const TrackingHandlers = HttpApiBuilder.group(CompApi, "tracking", (handlers) =>
  Effect.gen(function* () {
    const tracking = yield* Tracking;

    return handlers
      .handle("settings", () => Effect.flatMap(actor, tracking.settings))
      .handle("enable", () => Effect.flatMap(actor, tracking.enable))
      .handle("disable", () => Effect.flatMap(actor, tracking.disable))
      .handle("company", ({ params }) =>
        Effect.flatMap(actor, (who) => tracking.activity(who, "company", params.id)),
      )
      .handle("contact", ({ params }) =>
        Effect.flatMap(actor, (who) => tracking.activity(who, "contact", params.id)),
      );
  }),
);

/** Any website may load the script and send to these endpoints; none of them reads a cookie. */
const OPEN_CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
};

/** The body a snippet call sent (JSON as text/plain, to stay CORS-simple); "" when too long. */
const readText = (request: HttpServerRequest.HttpServerRequest) =>
  Number(request.headers["content-length"] ?? "0") > MAX_TRACKING_BODY
    ? Effect.succeed("")
    : request.text.pipe(Effect.orElseSucceed(() => ""));

const respond = (outcome: PublicOutcome) =>
  outcome.status === 204
    ? HttpServerResponse.empty({ status: 204, headers: OPEN_CORS })
    : HttpServerResponse.jsonUnsafe(
        { message: outcome.message },
        { status: outcome.status, headers: OPEN_CORS },
      );

const preflight = () =>
  Effect.succeed(HttpServerResponse.empty({ status: 204, headers: OPEN_CORS }));

/**
 * The website snippet's public routes (no session), all raw: the script, and page views and
 * identify as CORS-simple `text/plain` bodies with an open preflight. Rate limited per tracking
 * key and client address in the Tracking service.
 */
export const TrackingRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const tracking = yield* Tracking;

    yield* router.add("GET", TRACKING_SCRIPT_PATH, () =>
      Effect.succeed(
        HttpServerResponse.text(TRACKING_SCRIPT, {
          contentType: "text/javascript; charset=utf-8",
          headers: { ...OPEN_CORS, "cache-control": "public, max-age=3600" },
        }),
      ),
    );

    const routes = [
      [
        TRACKING_COLLECT_PATH,
        (text: string, ip: string | undefined) => {
          const payload = parseCollect(text);

          return payload ? tracking.collect(payload, ip) : Effect.succeed(badRequest);
        },
      ],
      [
        TRACKING_IDENTIFY_PATH,
        (text: string, ip: string | undefined) => {
          const payload = parseIdentify(text);

          return payload ? tracking.identify(payload, ip) : Effect.succeed(badRequest);
        },
      ],
    ] as const;

    for (const [path, call] of routes) {
      yield* router.add("OPTIONS", path, preflight);

      yield* router.add("POST", path, (request) =>
        readText(request).pipe(
          Effect.flatMap((text) => call(text, requestIp(request))),
          Effect.map(respond),
        ),
      );
    }
  }),
);
