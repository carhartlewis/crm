import { setMailConnection } from "./mail-connection.ts";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { SessionUser } from "@comp/core/api";
import { createAuth } from "@comp/core/auth";
import { registerAgentClient, WORKSPACE_CLAIM } from "@comp/core/auth/mcp";
import { requireMcpAuth } from "@better-auth/mcp";
import {
  type AgentTokenOrigin,
  isAgentToken,
  type StepScope,
  verifyAgentToken,
} from "@comp/core/auth/agent-token";
import { isUsageOrigin, type UsageOrigin } from "@comp/core/usage";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { AppConfig } from "../config.ts";
import type { DesktopCallback, DesktopStart } from "../http/desktop.ts";
import { agentRoute } from "./agent-route.ts";
import { makeDesktopHandoff } from "./desktop-handoff.ts";
import { Images } from "./Images.ts";
import { Kv } from "./Kv.ts";
import { Memory, supermemoryKey } from "./Memory.ts";
import { Postgres } from "./Postgres.ts";
import { Hub } from "./hub/Hub.ts";

export class AuthError extends Schema.TaggedError<AuthError>()("AuthError", {
  cause: Schema.Defect(),
}) {}

/** The signed-in user and the workspace the session acts in (not yet checked for membership). */
export interface SessionInfo {
  readonly user: SessionUser;
  readonly activeWorkspaceId: string | null;
}

/** The caller of the MCP gateway, from a verified access token. */
export interface McpPrincipal {
  readonly userId: string;
  readonly workspaceId: string;
  /** From an agent token: what runs the turn and its record, for usage (ADR 0027). */
  readonly origin?: UsageOrigin;
  readonly record?: { readonly kind: string; readonly id: string } | null;
  /** An agent token's own origin (`workflow` for an agent step's session); none for OAuth. */
  readonly agentOrigin?: AgentTokenOrigin;
  /** A step token's step (spec 5.2). Only routes that ask for step tokens get one. */
  readonly step?: StepScope;
}

/** What a guarded route accepts besides chat and OAuth tokens. */
export interface ProtectOptions {
  /** Only step tokens (the step gateway); every other route refuses them. */
  readonly steps?: boolean;
  /**
   * Only workflow editor tokens (origin `workflow-editor`, the editor's own routes); every other
   * route refuses them, so an editor token can never call the gateway's tools.
   */
  readonly editor?: boolean;
}

/**
 * Whether an agent token may reach a route: a step token reaches only the step gateway, an
 * editor token only the editor routes, and those routes take no other agent token.
 */
export function agentTokenFits(
  principal: Pick<McpPrincipal, "step" | "agentOrigin">,
  options: ProtectOptions,
): boolean {
  if (Boolean(principal.step) !== Boolean(options.steps)) return false;

  return (principal.agentOrigin === "workflow-editor") === Boolean(options.editor);
}

export interface AuthService {
  readonly setMailConnection: (userId: string, connect: boolean) => Promise<void>;
  readonly googleTokens: (
    userId: string,
    accountId: string,
  ) => Promise<{ accessToken: string; idToken?: string | undefined }>;
  /** better-auth's Web handler for `/api/auth/*` and its `/.well-known/*` discovery documents. */
  readonly handler: (request: Request) => Promise<Response>;
  /** Resolves the session from request headers (cookie). `None` when signed out. */
  readonly session: (headers: Headers) => Effect.Effect<Option.Option<SessionInfo>, AuthError>;
  /**
   * Guards the MCP gateway: verifies the bearer token (signature, issuer, audience, expiry) and
   * calls `handler` with its user and workspace. Without a valid token it answers 401 with the
   * RFC 9728 challenge that starts the agent's sign-in.
   */
  readonly protectMcp: (
    handler: (request: Request, principal: McpPrincipal) => Promise<Response>,
    options?: ProtectOptions,
  ) => (request: Request) => Promise<Response>;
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

const decodeMcpClaims = Schema.decodeUnknownOption(
  Schema.Struct({ sub: Schema.NonEmptyString, [WORKSPACE_CLAIM]: Schema.NonEmptyString }),
);

const decodeRedirect = Schema.decodeUnknownPromise(Schema.Struct({ url: Schema.String }));

/** better-auth as an Effect service. Tests provide `Auth.of(...)` with a fake instead of this layer. */
export class Auth extends Context.Service<Auth, AuthService>()("@comp/api/services/Auth") {
  static readonly layer = Layer.effect(
    Auth,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const pool = yield* Postgres;
      const kv = yield* Kv;
      const images = yield* Images;
      const memory = yield* Memory;
      const hub = yield* Hub;

      const gateway = new URL("/api/mcp", config.authUrl).href;

      const agentCallbackPrefix = agentRoute(
        config.agentUrl,
        "/eve/v1/connections/connections/callback/",
      ).href;

      const auth = createAuth({
        database: pool,
        kv,
        secret: Redacted.value(config.authSecret),
        baseURL: config.authUrl.origin,
        trustedOrigins: [config.webOrigin.origin],
        google: {
          clientId: config.googleClientId,
          clientSecret: Redacted.value(config.googleClientSecret),
        },
        async onGoogleAccount(grant) {
          await pool.query(
            `INSERT INTO mailbox (id,account_id,user_id,address,google_sub,granted_scopes,status)
             VALUES ($1,$2,$3,$4,$5,$6,$7)
             ON CONFLICT (account_id) DO UPDATE SET address=EXCLUDED.address,
             granted_scopes=EXCLUDED.granted_scopes, updated_at=now(), last_error=NULL,
             status=CASE WHEN mailbox.status IN ('paused','disconnected') THEN mailbox.status ELSE EXCLUDED.status END`,
            [
              createId(ID_PREFIXES.mailbox),
              grant.accountId,
              grant.userId,
              grant.address,
              grant.googleSub,
              grant.grantedScopes,
              grant.hasRefreshToken ? "active" : "needs_reconnect",
            ],
          );
        },
        images,
        mcp: {
          resource: gateway,
          loginPage: new URL("/sign-in", config.webOrigin).href,
          consentPage: new URL("/settings/connections", config.webOrigin).href,
          agentCallbackPrefix,
        },
        // Researches the new workspace's website into its memory (ADR 0014).
        onWorkspaceCreated: (workspaceId) => {
          void memory.researchWorkspace(workspaceId);
          // The workspace's system workflows, its core checks among them (ADR 0057), on the
          // hub's queue, so they exist whether or not the agent is on.
          hub
            .provision(workspaceId)
            .catch((cause: unknown) =>
              Effect.runFork(Effect.logWarning("workflows: provision failed", cause)),
            );
        },
        // `member.joined` (spec 4.5): better-auth writes the member outside our transactions.
        onMemberJoined: (workspaceId, userId) => {
          hub
            .recordNow([
              {
                type: "member.joined",
                workspaceId,
                subjectId: userId,
                actorUserId: userId,
                payload: {},
              },
            ])
            .catch((cause: unknown) =>
              Effect.runFork(Effect.logWarning("workflows: member.joined failed", cause)),
            );
        },
        // Browser sign-ins a removed member saved stop running until an owner or admin saves
        // them again (ADR 0058).
        onMemberRemoved: (workspaceId, userId) => {
          pool
            .query(
              `UPDATE browser_signin SET status = 'paused', updated_at = now()
               WHERE workspace_id = $1 AND owner_user_id = $2`,
              [workspaceId, userId],
            )
            .catch((cause: unknown) =>
              Effect.runFork(Effect.logWarning("browser sign-ins: pausing failed", cause)),
            );
        },
        memoryEnabled: Option.isSome(supermemoryKey(config.supermemoryApiKey)),
      });

      yield* Effect.tryPromise({
        try: async () =>
          registerAgentClient((await auth.$context).adapter, {
            resource: gateway,
            agentCallbackPrefix,
          }),
        catch: (cause) => new AuthError({ cause }),
      });

      const agentSecret = Option.map(config.agentProxySecret, Redacted.value);

      /** A chat's caller, from a token the agent signed with the shared secret (ADR 0018). */
      const agentPrincipal = async (token: string): Promise<McpPrincipal | null> => {
        if (Option.isNone(agentSecret)) return null;

        const claims = await verifyAgentToken(agentSecret.value, token);

        if (!claims) return null;

        // Membership is checked on every call: a removed member's token stops working at once.
        const member = await pool.query(
          'SELECT 1 FROM "member" WHERE "organizationId" = $1 AND "userId" = $2 LIMIT 1',
          [claims.workspaceId, claims.userId],
        );

        if (!member.rowCount) return null;

        return {
          userId: claims.userId,
          workspaceId: claims.workspaceId,
          record: claims.record ?? null,
          agentOrigin: claims.origin,
          // Usage is filed under the origins it knows; a workflow chat is a chat.
          origin: claims.origin && isUsageOrigin(claims.origin) ? claims.origin : undefined,
          step: claims.step,
        };
      };

      const protectMcp: AuthService["protectMcp"] = (handler, options = {}) => {
        const oauth = requireMcpAuth(
          auth,
          async (request, claims) =>
            Option.match(decodeMcpClaims(claims), {
              // A token minted without a workspace (no consent reference) is not usable here.
              onNone: () => Response.json({ error: "invalid_token" }, { status: 403 }),
              onSome: (valid) =>
                handler(request, { userId: valid.sub, workspaceId: valid[WORKSPACE_CLAIM] }),
            }),
          { resource: gateway },
        );

        return async (request) => {
          const token = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";

          if (!isAgentToken(token))
            return options.steps
              ? Response.json({ error: "invalid_token" }, { status: 401 })
              : oauth(request);

          const principal = await agentPrincipal(token);

          if (!principal) return Response.json({ error: "invalid_token" }, { status: 401 });

          if (!agentTokenFits(principal, options))
            return Response.json({ error: "invalid_token" }, { status: 403 });

          return handler(request, principal);
        };
      };

      const session = Effect.fn("Auth.session")(function* (headers: Headers) {
        const result = yield* Effect.tryPromise({
          try: () => auth.api.getSession({ headers }),
          catch: (cause) => new AuthError({ cause }),
        });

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
        kv,
        apiOrigin: config.authUrl,
        now: Date.now,
        startGoogle: async (callbackURL) => {
          const response = await auth.api.signInSocial({
            // Errors return to the same callback, so the app hears about them immediately.
            body: { provider: "google", callbackURL, errorCallbackURL: callbackURL },
            asResponse: true,
          });

          const { url } = await decodeRedirect(await response.json());

          return { url, cookies: response.headers.getSetCookie() };
        },
        session: async (headers) => {
          const result = await auth.api.getSession({ headers });

          return result
            ? { userId: result.user.id, createdAt: new Date(result.session.createdAt) }
            : null;
        },
        signOut: async (headers) =>
          (await auth.api.signOut({ headers, asResponse: true })).headers.getSetCookie(),
      });

      const desktopStart = (request: DesktopStart, clientIp: string | undefined) =>
        Effect.tryPromise({
          try: () => handoff.start(request, clientIp),
          catch: (cause) => new AuthError({ cause }),
        }).pipe(Effect.tapError((error) => Effect.logError("desktop sign-in start failed", error)));

      const desktopFinish = (
        headers: Headers,
        callback: DesktopCallback,
        oauthError: string | null,
      ) =>
        Effect.tryPromise({
          try: () => handoff.finish(headers, callback, oauthError),
          catch: (cause) => new AuthError({ cause }),
        }).pipe(
          Effect.tapError((error) => Effect.logError("desktop sign-in callback failed", error)),
        );

      const googleTokens: AuthService["googleTokens"] = (userId, accountId) =>
        auth.api.getAccessToken({ body: { userId, accountId } });

      return Auth.of({
        setMailConnection: (userId, connect) => setMailConnection(pool, userId, connect),
        googleTokens,
        handler: auth.handler,
        session,
        protectMcp,
        desktopStart,
        desktopFinish,
      });
    }),
  ).pipe(Layer.provide([Postgres.layer, Kv.layer, Images.layer, Memory.layer, Hub.layer]));
}
