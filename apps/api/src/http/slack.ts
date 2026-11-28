import { createId, ID_PREFIXES } from "@crm/core/ids";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { HttpEffect, HttpRouter } from "effect/http";
import { AppConfig } from "../config.ts";
import { Auth } from "../services/Auth.ts";
import { secretCipher } from "../services/Connections.ts";
import { Kv } from "../services/Kv.ts";
import { Postgres } from "../services/Postgres.ts";

const grant = Schema.decodeUnknownOption(
  Schema.Struct({
    ok: Schema.Literal(true),
    team: Schema.Struct({ id: Schema.String.check(Schema.isPattern(/^T[A-Z0-9]+$/)) }),
    authed_user: Schema.Struct({ id: Schema.String.check(Schema.isPattern(/^[UW][A-Z0-9]+$/)) }),
    access_token: Schema.String.check(Schema.isPattern(/^xoxb-/)),
  }),
);

const native = "@native/slack";

const json = (value: Record<string, string | number>, status = 200) =>
  Response.json(value, { status, headers: { "cache-control": "no-store" } });

const fail = (message: string, status: number) => json({ message }, status);

export const SlackRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const config = yield* AppConfig;
    const db = yield* Postgres;
    const kv = yield* Kv;
    const auth = yield* Auth;
    const cipher = secretCipher(Redacted.value(config.authSecret));
    const callback = new URL("/api/slack/callback", config.webOrigin).href;
    const clientId = Option.getOrNull(config.slackClientId);
    const clientSecret = Option.getOrNull(config.slackClientSecret);

    const session = (req: Request) =>
      Effect.runPromise(auth.session(req.headers).pipe(Effect.map(Option.getOrNull)));

    const finish = (ok: boolean) => {
      const url = new URL("/settings/connections", config.webOrigin);
      url.searchParams.set(ok ? "connected" : "error", ok ? "Slack" : "failed");

      return Response.redirect(url.href, 303);
    };

    const connect = async (req: Request) => {
      if (req.headers.get("origin") !== config.webOrigin.origin) return fail("Invalid origin", 403);
      const who = await session(req);

      if (!who?.activeWorkspaceId) return fail("Choose a workspace first.", 401);

      if (req.method === "DELETE") {
        await db.query(
          "DELETE FROM connection WHERE integration=$1 AND user_id=$2 AND workspace_id=$3",
          [native, who.user.id, who.activeWorkspaceId],
        );

        return json({});
      }

      if (!clientId || !clientSecret) return fail("Slack is not configured for this CRM yet.", 503);
      const state = randomBytes(32).toString("hex");
      await kv.set(
        "slack:oauth:" + state,
        JSON.stringify([who.user.id, who.activeWorkspaceId]),
        600,
      );
      const url = new URL("https://slack.com/oauth/v2/authorize");
      url.search = new URLSearchParams({
        client_id: clientId,
        scope: "chat:write,im:history,files:write",
        redirect_uri: callback,
        state,
      }).toString();

      return json({ url: url.href });
    };

    yield* router.add("POST", "/api/slack/connect", () => HttpEffect.fromWebHandler(connect));
    yield* router.add("DELETE", "/api/slack/connect", () => HttpEffect.fromWebHandler(connect));
    yield* router.add("GET", "/api/slack/callback", () =>
      HttpEffect.fromWebHandler(async (req) => {
        const params = new URL(req.url).searchParams;
        const state = params.get("state") ?? "";

        if (!/^[a-f0-9]{64}$/.test(state) || !clientId || !clientSecret) return finish(false);
        const who = await session(req);
        const pending = await kv.take("slack:oauth:" + state);
        const code = params.get("code");

        if (
          !code ||
          !who?.activeWorkspaceId ||
          pending !== JSON.stringify([who.user.id, who.activeWorkspaceId])
        )
          return finish(false);

        const res = await fetch("https://slack.com/api/oauth.v2.access", {
          method: "POST",
          body: new URLSearchParams({
            client_id: clientId,
            client_secret: Redacted.value(clientSecret),
            code,
            redirect_uri: callback,
          }),
        });

        const result = grant(await res.json());

        if (!res.ok || Option.isNone(result)) return finish(false);
        const { team, authed_user, access_token } = result.value;
        const credentials = [team.id, authed_user.id, await cipher.seal(access_token)].join(":");

        const saved = await db.query(
          `INSERT INTO connection(id,user_id,workspace_id,integration,access,credentials,created_at,updated_at)
      SELECT $1,$2,$3,$4,'write',$5,now(),now() FROM member WHERE "userId"=$2 AND "organizationId"=$3
      ON CONFLICT(workspace_id,user_id,integration) DO UPDATE SET credentials=excluded.credentials,updated_at=CASE
        WHEN split_part(connection.credentials,':',1)=split_part(excluded.credentials,':',1)
         AND split_part(connection.credentials,':',2)=split_part(excluded.credentials,':',2)
        THEN connection.updated_at ELSE now() END`,
          [
            createId(ID_PREFIXES.connection),
            who.user.id,
            who.activeWorkspaceId,
            native,
            credentials,
          ],
        );

        return finish(saved.rowCount === 1);
      }),
    );

    // Only the signed Slack channel may resolve an installation or the person behind a DM.
    yield* router.add("GET", "/api/agent/slack", () =>
      HttpEffect.fromWebHandler(async (req) => {
        const secret = Option.getOrNull(config.agentProxySecret);
        const given = Buffer.from(req.headers.get("authorization") ?? "");
        const expected = Buffer.from("Bearer " + (secret ? Redacted.value(secret) : ""));

        if (!secret || given.length !== expected.length || !timingSafeEqual(given, expected))
          return fail("Unauthorized", 401);
        const params = new URL(req.url).searchParams;
        const team = params.get("team") ?? "";
        const user = params.get("user");

        if (!/^T[A-Z0-9]+$/.test(team) || (user !== null && !/^[UW][A-Z0-9]+$/.test(user)))
          return fail("Invalid identity", 400);

        const rows = await db.query<{
          user_id: string;
          workspace_id: string;
          credentials: string;
          updated_at: Date;
        }>(
          `SELECT c.user_id,c.workspace_id,c.credentials,c.updated_at FROM connection c
      JOIN member m ON m."userId"=c.user_id AND m."organizationId"=c.workspace_id
      WHERE c.integration=$1 AND split_part(c.credentials,':',1)=$2 AND ($3::text IS NULL OR split_part(c.credentials,':',2)=$3)
      ORDER BY c.updated_at DESC LIMIT 2`,
          [native, team, user],
        );

        const row = rows.rows[0];

        if (!row || (user && rows.rows.length !== 1))
          return fail("Connect Slack to one CRM workspace.", 404);

        if (!user)
          return json({
            token: await cipher.open(
              row.credentials.slice(row.credentials.indexOf(":", team.length + 1) + 1),
            ),
          });

        return json({
          userId: row.user_id,
          workspaceId: row.workspace_id,
          since: row.updated_at.getTime(),
          origin: config.webOrigin.origin,
        });
      }),
    );
  }),
);
