import { createGateway } from "@comp/integrations/gateway";
import { clientMetadata } from "@comp/integrations/oauth";
import { Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { Auth, type McpPrincipal } from "../domains/auth/auth.ts";
import { CompTools } from "../domains/comp-tools/comp-tools.ts";
import { Connections } from "../domains/connections/connections.ts";
import { makeRunner } from "../platform/runtime.ts";
import { toBetterAuth, webRequest } from "./auth-routes.ts";

/** Shown in a signed-out browser after a sign-in started in the desktop app. */
function finishedPage(target: URL) {
  const connected = target.searchParams.get("connected");

  const message = connected
    ? "The app is connected. You can close this tab and go back to Comp AI."
    : "The app could not be connected. Go back to Comp AI and try again.";

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Comp AI</title></head><body style="font-family: system-ui, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0"><p>${message}</p></body></html>`;
}

const postOnly = () =>
  Effect.succeed(HttpServerResponse.empty({ status: 405, headers: { allow: "POST" } }));

/**
 * Connections outside the JSON API, all raw: the MCP gateway the agent calls (a JSON-RPC proxy
 * over better-auth MCP tokens), its RFC 9728 and RFC 8414 discovery documents (better-auth's, at
 * the origin root), this app's OAuth Client ID Metadata Document, and the OAuth redirect from each
 * app.
 */
export const GatewayRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const auth = yield* Auth;
    const connections = yield* Connections;
    const compTools = yield* CompTools;
    // The gateway's callbacks are Promises; their effects run in this layer's context and scope.
    const runner = yield* makeRunner();

    const gateway = createGateway<McpPrincipal>({
      connections: (principal) => runner.run(connections.gatewayConnections(principal)),
      // The CRM's own records and memory, as `comp__<tool>` (ADR 0018).
      local: compTools.forCaller,
      fetch: connections.oauth.fetch,
      onError: (error, integration) => {
        runner.fork("gateway", Effect.logWarning(`gateway: ${integration} failed`, error));
      },
    });

    yield* Effect.addFinalizer(() =>
      Effect.tryPromise(() => gateway.close()).pipe(
        Effect.catch((error) => Effect.logWarning("gateway: close failed", error)),
      ),
    );

    const toAuth = toBetterAuth(auth);

    yield* router.add("GET", "/.well-known/oauth-protected-resource/*", toAuth);
    yield* router.add("GET", "/.well-known/oauth-authorization-server/*", toAuth);

    /** The gateway's JSON-RPC answer for a verified caller; a rejection ends in a 500. */
    const forward = Effect.fn("Gateway.fetch")(function* (
      request: Request,
      principal: McpPrincipal,
    ) {
      return yield* Effect.tryPromise(() => gateway.fetch(request, principal));
    });

    // The guard's refusals (401 with the sign-in challenge, 403) pass unchanged.
    yield* router.add("POST", "/api/mcp", (request) =>
      Effect.gen(function* () {
        const web = yield* webRequest(request);
        const verdict = yield* auth.authorizeMcp(web);

        return HttpServerResponse.fromWeb(
          verdict.passed ? yield* forward(web, verdict.principal) : verdict.response,
        );
      }),
    );
    // Stateless gateway: no SSE stream to resume and no session to end.
    yield* router.add("GET", "/api/mcp", postOnly);
    yield* router.add("DELETE", "/api/mcp", postOnly);

    yield* router.add("GET", "/api/connections/client-metadata.json", () =>
      Effect.succeed(HttpServerResponse.jsonUnsafe(clientMetadata(connections.oauth))),
    );

    yield* router.add("GET", "/api/connections/callback", (request) =>
      Effect.gen(function* () {
        const url = new URL(request.url, "http://api");

        const session = yield* auth.session(new Headers(request.headers)).pipe(
          Effect.map(Option.getOrNull),
          Effect.orElseSucceed(() => null),
        );

        const target = yield* connections.callback(session?.user.id ?? null, {
          state: url.searchParams.get("state"),
          code: url.searchParams.get("code"),
          iss: url.searchParams.get("iss"),
          error: url.searchParams.get("error"),
        });

        // The system browser (desktop) isn't signed in to the web app; tell the user to go back.
        if (!session) return HttpServerResponse.html(finishedPage(target));

        return HttpServerResponse.redirect(target.href, { status: 302 });
      }),
    );
  }),
);
