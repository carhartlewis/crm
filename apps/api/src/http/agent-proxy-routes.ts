import { NotFound, Unauthorized } from "@comp/core/api";
import { Effect, Layer, Option, Result } from "effect";
import { HttpMiddleware, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { Auth } from "../domains/auth/auth.ts";
import {
  type ChatActor,
  Chats,
  isRelayPath,
  isRelaySocketPath,
  relayTicketSocketPath,
} from "../domains/chats/chats.ts";
import { PROXY_HEADERS, proxyFailure } from "./proxy-failure.ts";
import { pipeRelaySocket } from "./relay-socket.ts";

const AGENT_PATH = /^\/api\/chats\/([^/]+)\/agent(\/.*)$/;

/** The desktop relay calls for every batch of browser traffic: log only its failures. */
const quietRelay = Effect.fnUntraced(function* (response: HttpServerResponse.HttpServerResponse) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const path = AGENT_PATH.exec(new URL(request.url, "http://api").pathname)?.[2] ?? "";

  return response.status < 400 && isRelayPath(path)
    ? yield* HttpMiddleware.withLoggerDisabled(Effect.succeed(response))
    : response;
});

/**
 * The agent proxy (ADR 0018), a raw route because eve's NDJSON stream passes straight through.
 * The browser's `useEveAgent` uses `/api/chats/<id>/agent` as its base URL; the Chats service
 * checks the chat and forwards only that chat's own session routes.
 */
export const AgentProxyRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const auth = yield* Auth;
    const chats = yield* Chats;

    const proxy = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const match = AGENT_PATH.exec(new URL(request.url, "http://api").pathname);

      const session = yield* auth
        .session(new Headers(request.headers))
        .pipe(Effect.orElseSucceed(() => Option.none()));

      if (Option.isNone(session))
        return proxyFailure(new Unauthorized({ message: "Not signed in" }));

      if (!match?.[1] || !match[2])
        return proxyFailure(new NotFound({ message: "Chat not found" }));

      const { user, activeWorkspaceId } = session.value;
      const chatId = decodeURIComponent(match[1]);

      const caller: ChatActor = {
        id: user.id,
        name: user.name,
        email: user.email,
        activeWorkspaceId,
      };

      // The desktop relay's WebSocket ticket (ADR 0045), checked like a relay request.
      const socketPath = relayTicketSocketPath(match[2]);

      if (socketPath && request.method === "POST")
        return yield* chats.relayTicket(caller, chatId, socketPath).pipe(
          Effect.map((issued) => HttpServerResponse.jsonUnsafe(issued, { headers: PROXY_HEADERS })),
          Effect.catch((error) => Effect.succeed(proxyFailure(error))),
        );

      const web = yield* Effect.orDie(HttpServerRequest.toWeb(request));

      return yield* chats.forward(caller, chatId, match[2], web).pipe(
        Effect.map(HttpServerResponse.fromWeb),
        Effect.catch((error) => Effect.succeed(proxyFailure(error))),
      );
    });

    // The desktop relay's WebSocket: the ticket names the caller, then frames pass straight
    // through to the agent's socket, as the caller (ADR 0045).
    const relaySocket = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = new URL(request.url, "http://api");
      const match = AGENT_PATH.exec(url.pathname);

      if (!match?.[1] || !match[2] || !isRelaySocketPath(match[2]))
        return HttpServerResponse.empty({ status: 404 });

      const caller = yield* chats.redeemRelayTicket(
        url.searchParams.get("ticket") ?? "",
        decodeURIComponent(match[1]),
        match[2],
      );

      if (Option.isNone(caller)) return HttpServerResponse.empty({ status: 401 });

      const upstream = yield* Effect.result(chats.relaySocket(caller.value, match[2]));

      if (Result.isFailure(upstream)) return HttpServerResponse.empty({ status: 502 });

      const socket = yield* request.upgrade;
      yield* pipeRelaySocket(socket, upstream.success);

      return HttpServerResponse.empty();
    }).pipe(
      Effect.catch(() => Effect.succeed(HttpServerResponse.empty({ status: 400 }))),
      HttpMiddleware.withLoggerDisabled,
    );

    yield* router.add("GET", "/api/chats/:id/agent/eve/v1/browser/:session/relay/ws", relaySocket);
    yield* router.add("GET", "/api/chats/:id/agent/eve/v1/browser/:session/view/ws", relaySocket);
    yield* router.add("*", "/api/chats/:id/agent/*", Effect.flatMap(proxy, quietRelay));
  }),
);
