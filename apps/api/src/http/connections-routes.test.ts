import {
  Authentication,
  ConnectionsApi,
  CurrentSession,
  CurrentUser,
  SessionUser,
  Unauthorized,
} from "@comp/core/api";
import { afterAll, describe, expect, test } from "bun:test";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServer, HttpServerRequest } from "effect/http";
import { HttpApi, HttpApiBuilder } from "effect/http-api";
import { Connections } from "../domains/connections/connections.ts";
import { fakeSts, type FakeRole, memoryConnections } from "../domains/connections/testing.ts";
import { ConnectionsHandlers } from "./connections-routes.ts";

/** `CompApi` with only the connections group, under its id and prefix. */
const ConnectionsGroupApi = HttpApi.make("comp").add(ConnectionsApi).prefix("/api");

/**
 * `ConnectionsApi` over HTTP (spec 9.1.3, 11): the handlers, the typed refusals and their
 * statuses. The service's rules are covered in `domains/connections/connections.test.ts`.
 */

const WS = "ws_1";

const roles: FakeRole[] = [];

const setup = memoryConnections(
  {
    members: [
      { workspaceId: WS, userId: "u_owner", role: "owner" },
      { workspaceId: WS, userId: "u_member", role: "member" },
    ],
    vendors: [
      {
        id: "vnd_aws",
        workspaceId: WS,
        name: "AWS",
        domain: "aws.amazon.com",
        integration: "aws",
        status: "active",
      },
    ],
  },
  { sts: fakeSts(roles) },
);

// "user=<id>" in the cookie is a session of that user, acting in ws_1.
const FakeAuthentication = Layer.succeed(
  Authentication,
  Authentication.of((httpEffect) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const userId = /user=(\w+)/.exec(request.headers["cookie"] ?? "")?.[1];

      if (!userId) return yield* new Unauthorized({ message: "Not signed in" });

      return yield* httpEffect.pipe(
        Effect.provideService(
          CurrentUser,
          new SessionUser({
            id: userId,
            name: userId,
            email: `${userId}@example.com`,
            emailVerified: true,
            image: null,
          }),
        ),
        Effect.provideService(CurrentSession, { activeWorkspaceId: WS }),
      );
    }),
  ),
);

const app = HttpRouter.toWebHandler(
  HttpApiBuilder.layer(ConnectionsGroupApi).pipe(
    Layer.provide(ConnectionsHandlers),
    Layer.provide([
      Layer.succeed(Connections, setup.service),
      FakeAuthentication,
      HttpServer.layerServices,
    ]),
  ),
  { disableLogger: true },
);

afterAll(() => app.dispose());

function send(
  method: string,
  path: string,
  user: string | null,
  body?: Readonly<Record<string, string | number | boolean>>,
) {
  const headers = new Headers(user ? { cookie: `user=${user}` } : {});
  const init: RequestInit = { method, headers };

  if (body !== undefined) {
    headers.set("content-type", "application/json");
    init.body = JSON.stringify(body);
  }

  return app.handler(new Request(`http://api.test${path}`, init));
}

const decodeStart = Schema.decodeUnknownSync(
  Schema.Struct({
    kind: Schema.Literal("aws-role"),
    connection_id: Schema.String,
    cloudshell_script: Schema.String,
  }),
);

const decodeSaved = Schema.decodeUnknownSync(
  Schema.Struct({ connection_id: Schema.String, txid: Schema.Number }),
);

describe("ConnectionsApi", () => {
  test("needs a session", async () => {
    expect((await send("GET", "/api/connections", null)).status).toBe(401);
  });

  test("an owner connects AWS; a member is refused; the list never carries credentials", async () => {
    expect((await send("POST", "/api/vendors/vnd_aws/connect", "u_member", {})).status).toBe(403);

    const started = decodeStart(
      await (await send("POST", "/api/vendors/vnd_aws/connect", "u_owner", {})).json(),
    );

    const externalId =
      /"sts:ExternalId": "([A-Za-z0-9_-]+)"/.exec(started.cloudshell_script)?.[1] ?? "";

    const role = "arn:aws:iam::123456789012:role/CompAI-VendorAccess-x";

    roles.push({ arn: role, externalId });

    const completed = await send(
      "POST",
      `/api/connections/${started.connection_id}/complete`,
      "u_owner",
      { kind: "aws-role", role_arn: role },
    );

    const saved = decodeSaved(await completed.json());

    expect(saved.connection_id).toBe(started.connection_id);

    const listed = await (await send("GET", "/api/connections", "u_member")).text();

    expect(listed).toContain('"account_key":"123456789012"');
    expect(listed).not.toContain("credentials");
    expect(listed).not.toContain(externalId);

    // Any member scans; the interval is checked; owners disconnect.
    expect(
      (await send("POST", `/api/connections/${saved.connection_id}/scan`, "u_member")).status,
    ).toBe(200);
    expect(
      (
        await send("PATCH", `/api/connections/${saved.connection_id}`, "u_owner", {
          scan_interval_minutes: 30,
        })
      ).status,
    ).toBe(400);
    expect(
      (await send("DELETE", `/api/connections/${saved.connection_id}`, "u_member")).status,
    ).toBe(403);
    expect(
      (await send("DELETE", `/api/connections/${saved.connection_id}`, "u_owner")).status,
    ).toBe(200);
    expect(
      (await send("DELETE", `/api/connections/${saved.connection_id}`, "u_owner")).status,
    ).toBe(404);
  });

  test("the catalog lists every entry with its audience", async () => {
    const catalog = Schema.decodeUnknownSync(
      Schema.Array(Schema.Struct({ id: Schema.String, audience: Schema.String })),
    )(await (await send("GET", "/api/connections/catalog", "u_member")).json());

    expect(catalog.find((entry) => entry.id === "aws")?.audience).toBe("workspace");
    expect(catalog.find((entry) => entry.id === "granola")?.audience).toBe("personal");
  });
});
