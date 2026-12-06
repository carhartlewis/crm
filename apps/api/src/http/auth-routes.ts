import { Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerError, HttpServerRequest, HttpServerResponse } from "effect/http";
import { Auth } from "../domains/auth/auth.ts";
import { requestIp, withClientIp } from "./client-ip.ts";
import { callbackFromUrl, startFromUrl } from "./desktop.ts";

const badRequest = HttpServerResponse.text("Invalid desktop sign-in request", { status: 400 });

/** The request as a Web `Request`; a request that cannot be one fails as the server's own error. */
export const webRequest = (request: HttpServerRequest.HttpServerRequest) =>
  HttpServerRequest.toWeb(request).pipe(
    Effect.mapError((reason) => new HttpServerError.HttpServerError({ reason })),
  );

/** Hands a request to better-auth's handler, with the client's IP for its rate limits. */
export const toBetterAuth = (auth: typeof Auth.Service) =>
  Effect.fn("http.toBetterAuth")(function* (request: HttpServerRequest.HttpServerRequest) {
    const web = yield* webRequest(request);
    const response = yield* auth.handler(withClientIp(web, requestIp(request)));

    return HttpServerResponse.fromWeb(response);
  });

/**
 * better-auth owns `/api/auth/*` (sign-in, sign-out, session, OAuth callbacks): a proxy to its Web
 * handler. The two `/api/desktop/*` routes run Google sign-in in the system browser for the
 * Electron app and answer with redirects.
 */
export const AuthRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const auth = yield* Auth;

    yield* router.add("*", "/api/auth/*", toBetterAuth(auth));

    yield* router.add("GET", "/api/desktop/google", (request) =>
      Option.match(startFromUrl(new URL(request.url, "http://api")), {
        onNone: () => Effect.succeed(badRequest),
        onSome: (start) =>
          auth.desktopStart(start, requestIp(request)).pipe(Effect.map(HttpServerResponse.fromWeb)),
      }),
    );

    yield* router.add("GET", "/api/desktop/callback", (request) =>
      Option.match(callbackFromUrl(new URL(request.url, "http://api")), {
        onNone: () => Effect.succeed(badRequest),
        onSome: ({ callback, oauthError }) =>
          auth
            .desktopFinish(new Headers(request.headers), callback, oauthError)
            .pipe(Effect.map(HttpServerResponse.fromWeb)),
      }),
    );
  }),
);
