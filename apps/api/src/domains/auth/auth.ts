import { SessionUser } from "@comp/core/api";
import { createAuth } from "@comp/core/auth";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { AppConfig } from "../../config.ts";
import type { DesktopCallback, DesktopStart } from "../../http/desktop.ts";
import { agentRoute } from "../../platform/agent-route.ts";
import { Images } from "../../platform/images.ts";
import { Kv } from "../../platform/kv.ts";
import { dieOnStoreError } from "../../platform/failures.ts";
import { Postgres } from "../../platform/postgres.ts";
import { makeRunner } from "../../platform/runtime.ts";
import { Hub } from "../hub/hub.ts";
import { Memory, supermemoryKey } from "../memory/memory.ts";
import {
  agentClaimsWith,
  googleTokensWith,
  handleRequest,
  handoffAuth,
  oauthCheckWith,
  readSession,
  registerAgent,
} from "./auth-adapter.ts";
import { AuthStore } from "./auth-store.ts";
import { makeDesktopHandoff } from "./desktop-handoff.ts";
import { handoffKv } from "./desktop-handoff-adapter.ts";
import { AuthError } from "./errors.ts";
import { authorizeMcpWith } from "./mcp-guard.ts";
import type { McpVerdict, ProtectOptions } from "./mcp-principal.ts";

export { AuthError } from "./errors.ts";

export {
  agentTokenFits,
  type McpPrincipal,
  type McpVerdict,
  type ProtectOptions,
} from "./mcp-principal.ts";

/** The signed-in user and the workspace the session acts in (not yet checked for membership). */
export interface SessionInfo {
  readonly user: SessionUser;
  readonly activeWorkspaceId: string | null;
}

export interface AuthService {
  /** Turns Google Mail on or off for the user's mailboxes. */
  readonly setMailConnection: (userId: string, connect: boolean) => Effect.Effect<void, AuthError>;
  /** A member's Google access token, refreshed by better-auth when it has expired. */
  readonly googleTokens: (
    userId: string,
    accountId: string,
  ) => Effect.Effect<{ accessToken: string; idToken?: string | undefined }, AuthError>;
  /** better-auth's Web handler for `/api/auth/*` and its `/.well-known/*` discovery documents. */
  readonly handler: (request: Request) => Effect.Effect<Response, AuthError>;
  /** Resolves the session from request headers (cookie). `None` when signed out. */
  readonly session: (headers: Headers) => Effect.Effect<Option.Option<SessionInfo>, AuthError>;
  /**
   * Guards the MCP gateway and the agent's routes: verifies the request's bearer token
   * (signature, issuer, audience, expiry; membership for agent tokens) and gives its user and
   * workspace, or the refusal to send as is. Without a valid token that is a 401 with the
   * RFC 9728 challenge that starts the agent's sign-in.
   */
  readonly authorizeMcp: (
    request: Request,
    options?: ProtectOptions,
  ) => Effect.Effect<McpVerdict, AuthError>;
  /** Desktop sign-in, step 1: record the attempt and send the browser to Google. */
  readonly desktopStart: (
    request: DesktopStart,
    clientIp: string | undefined,
  ) => Effect.Effect<Response, AuthError>;
  /** Desktop sign-in, step 2: verify the attempt and hand a single-use code to the app's loopback. */
  readonly desktopFinish: (
    headers: Headers,
    callback: DesktopCallback,
    oauthError: string | null,
  ) => Effect.Effect<Response, AuthError>;
}

const decodeUser = Schema.decodeUnknownEffect(SessionUser);

const decodeActiveWorkspace = Schema.decodeUnknownEffect(
  Schema.Struct({ activeOrganizationId: Schema.optional(Schema.NullOr(Schema.String)) }),
);

/** better-auth as an Effect service. Tests provide `Auth.of(...)` with a fake instead of this layer. */
export class Auth extends Context.Service<Auth, AuthService>()("@comp/api/auth/Auth") {
  /** Needs `AuthStore`, `Postgres` (better-auth's own tables), `Kv`, `Images`, `Memory` and `Hub`. */
  static readonly layer = Layer.effect(
    Auth,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const store = yield* AuthStore;
      const kv = yield* Kv;
      const images = yield* Images;
      const memory = yield* Memory;
      const hub = yield* Hub;
      // better-auth calls its hooks as Promise callbacks; they run here, in this layer's scope.
      const runner = yield* makeRunner();

      const gateway = new URL("/api/mcp", config.authUrl).href;

      const agentCallbackPrefix = agentRoute(
        config.agentUrl,
        "/eve/v1/connections/connections/callback/",
      ).href;

      const auth = createAuth({
        database: yield* Postgres,
        kv,
        secret: Redacted.value(config.authSecret),
        baseURL: config.authUrl.origin,
        trustedOrigins: [config.webOrigin.origin],
        google: {
          clientId: config.googleClientId,
          clientSecret: Redacted.value(config.googleClientSecret),
        },
        onGoogleAccount: (grant) => runner.run(store.saveMailbox(grant)),
        images,
        mcp: {
          resource: gateway,
          loginPage: new URL("/sign-in", config.webOrigin).href,
          consentPage: new URL("/settings/connections", config.webOrigin).href,
          agentCallbackPrefix,
        },
        onWorkspaceCreated: (workspaceId) => {
          // Researches the new workspace's website into its memory (ADR 0014).
          runner.fork("memory: workspace research failed", memory.researchWorkspace(workspaceId));
          // The workspace's system workflows, its core checks among them (ADR 0057), on the
          // hub's queue, so they exist whether or not the agent is on.
          runner.fork("workflows: provision failed", hub.provision(workspaceId));
        },
        // `member.joined` (spec 4.5): better-auth writes the member outside our transactions.
        onMemberJoined: (workspaceId, userId) => {
          runner.fork(
            "workflows: member.joined failed",
            hub.recordNow([
              {
                type: "member.joined",
                workspaceId,
                subjectId: userId,
                actorUserId: userId,
                payload: {},
              },
            ]),
          );
        },
        // Browser sign-ins a removed member saved stop running until an owner or admin saves
        // them again (ADR 0058).
        onMemberRemoved: (workspaceId, userId) => {
          runner.fork("browser sign-ins: pausing failed", store.pauseSignins(workspaceId, userId));
        },
        memoryEnabled: Option.isSome(supermemoryKey(config.supermemoryApiKey)),
      });

      yield* registerAgent(auth, { resource: gateway, agentCallbackPrefix });

      const authorize = authorizeMcpWith({
        verifyOAuth: oauthCheckWith(auth, gateway),
        agentClaims: agentClaimsWith(Option.map(config.agentProxySecret, Redacted.value)),
        isMember: store.isMember,
      });

      const authorizeMcp = Effect.fn("Auth.authorizeMcp")(function* (
        request: Request,
        options?: ProtectOptions,
      ) {
        const verdict: McpVerdict = yield* authorize(request, options);

        return verdict;
      }, dieOnStoreError);

      const session = Effect.fn("Auth.session")(function* (headers: Headers) {
        const result = yield* readSession(auth, headers);

        if (!result) return Option.none();

        const user = yield* decodeUser(result.user).pipe(
          Effect.mapError((cause) => new AuthError({ cause })),
        );

        const { activeOrganizationId } = yield* decodeActiveWorkspace(result.session).pipe(
          Effect.mapError((cause) => new AuthError({ cause })),
        );

        return Option.some<SessionInfo>({ user, activeWorkspaceId: activeOrganizationId ?? null });
      });

      const handoff = makeDesktopHandoff({
        kv: handoffKv(kv),
        apiOrigin: config.authUrl,
        ...handoffAuth(auth),
      });

      const desktopStart = Effect.fn("Auth.desktopStart")(
        function* (request: DesktopStart, clientIp: string | undefined) {
          return yield* handoff.start(request, clientIp);
        },
        Effect.tapError((error) => Effect.logError("desktop sign-in start failed", error)),
      );

      const desktopFinish = Effect.fn("Auth.desktopFinish")(
        function* (headers: Headers, callback: DesktopCallback, oauthError: string | null) {
          return yield* handoff.finish(headers, callback, oauthError);
        },
        Effect.tapError((error) => Effect.logError("desktop sign-in callback failed", error)),
      );

      return Auth.of({
        setMailConnection: Effect.fn("Auth.setMailConnection")(
          function* (userId: string, connect: boolean) {
            yield* store.setMailConnection(userId, connect);
          },
          Effect.mapError((cause) => new AuthError({ cause })),
        ),
        googleTokens: Effect.fn("Auth.googleTokens")(function* (userId: string, accountId: string) {
          return yield* googleTokensWith(auth)(userId, accountId);
        }),
        handler: Effect.fn("Auth.handler")(function* (request: Request) {
          return yield* handleRequest(auth, request);
        }),
        session,
        authorizeMcp,
        desktopStart,
        desktopFinish,
      });
    }),
  );
}
