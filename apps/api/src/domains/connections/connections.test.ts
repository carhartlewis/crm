import { connectionsSync } from "../../http/sync/record-shapes.ts";
import { describe, expect, test } from "bun:test";
import { Effect, Result } from "effect";
import { listConnectionTools, callConnectionTool } from "@comp/integrations/gateway";
import type { Actor } from "./connections.ts";
import { isSealed } from "./credentials.ts";
import type { GoogleAdminClient } from "../../integrations/google-workspace/client.ts";
import type { SlackApi } from "../../integrations/slack/client.ts";
import type { MemoryConnectionState } from "./connections-store-memory.ts";
import { fakeSts, type FakeRole, memoryConnections } from "./testing.ts";

const WS = "ws_1";

const vendor = (id: string, name: string, domain: string | null, integration: string | null) => ({
  id,
  workspaceId: WS,
  name,
  domain,
  integration,
  status: "active",
});

const seed = (): Partial<MemoryConnectionState> => ({
  members: [
    { workspaceId: WS, userId: "u_owner", role: "owner" },
    { workspaceId: WS, userId: "u_admin", role: "admin" },
    { workspaceId: WS, userId: "u_member", role: "member" },
    { workspaceId: WS, userId: "u_other", role: "member" },
  ],
  vendors: [
    vendor("vnd_aws", "AWS", "aws.amazon.com", "aws"),
    vendor("vnd_google", "Google Workspace", "workspace.google.com", "google-workspace"),
    vendor("vnd_slack", "Slack", "slack.com", "slack"),
    vendor("vnd_granola", "Granola", "granola.ai", "granola"),
    vendor("vnd_t3", "T3 Code", "t3.codes", null),
  ],
});

const as = (userId: string): Actor => ({ userId, activeWorkspaceId: WS });

/** The runtime of the newest setup: its memory stores, on its test clock. */
let active: ReturnType<typeof memoryConnections>["run"] | null = null;

/** `memoryConnections`, whose runtime `exec`, `ok` and `failure` then use. */
function setup(...args: Parameters<typeof memoryConnections>) {
  const built = memoryConnections(...args);

  active = built.run;

  return built;
}

const exec = <A, E>(effect: Effect.Effect<A, E>) => {
  if (!active) throw new Error("No setup");

  return active(effect);
};

const run = <A, E>(effect: Effect.Effect<A, E>) => exec(Effect.result(effect));

const ok = async <A, E>(effect: Effect.Effect<A, E>) => {
  const result = await run(effect);

  if (Result.isFailure(result))
    throw new Error(`Expected success, got ${JSON.stringify(result.failure)}`);

  return result.success;
};

const failure = async <A, E extends { name: string; message: string }>(
  effect: Effect.Effect<A, E>,
) => {
  const result = await run(effect);

  if (Result.isSuccess(result)) throw new Error("Expected a failure");

  return result.failure;
};

const ROLE = "arn:aws:iam::123456789012:role/CompAI-VendorAccess-x";

/** Awaits `pending` while the test clock moves on a second at a time, waking its sleeps. */
const settle = <A>(pending: Promise<A>, advance: (millis: number) => Promise<void>): Promise<A> =>
  Promise.race([pending.then((value) => ({ value })), Bun.sleep(1).then(() => null)]).then(
    (first) => (first ? first.value : advance(1000).then(() => settle(pending, advance))),
  );

/** Starts an AWS connect and returns its external id from the CloudShell script. */
async function startAws(
  service: ReturnType<typeof memoryConnections>["service"],
  userId = "u_owner",
  connectionId?: string,
) {
  const start = await ok(
    service.start(as(userId), "vnd_aws", connectionId ? { connection_id: connectionId } : {}),
  );

  if (start.kind !== "aws-role") throw new Error("Expected an aws-role start");

  const externalId = /"sts:ExternalId": "([A-Za-z0-9_-]+)"/.exec(start.cloudshell_script)?.[1];

  if (!externalId) throw new Error("No external id in the script");

  return { start, externalId };
}

/** Connects AWS through a role that requires its external id. */
async function connectAws(roleArn = ROLE) {
  const roles: FakeRole[] = [];
  const sts = fakeSts(roles);
  const built = setup(seed(), { sts });
  const { start, externalId } = await startAws(built.service);

  roles.push({ arn: roleArn, externalId });

  const saved = await ok(
    built.service.complete(as("u_owner"), start.connection_id, {
      kind: "aws-role",
      role_arn: roleArn,
    }),
  );

  return { ...built, roles, sts, saved, externalId };
}

/** A token endpoint's JSON answer. */
interface TokenAnswer {
  readonly ok?: boolean;
  readonly access_token?: string;
  readonly refresh_token?: string;
  readonly expires_in?: number;
  readonly error?: string;
  readonly team?: { readonly id: string };
  readonly authed_user?: { readonly id: string };
}

const googleToken =
  (body: TokenAnswer) => async (input: string | URL | Request, _init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);

    if (url.href === "https://oauth2.googleapis.com/token") return Response.json(body);

    if (url.href === "https://slack.com/api/oauth.v2.access") return Response.json(body);

    return new Response("not found", { status: 404 });
  };

function fakeGoogle(seen: string[]): (token: () => Promise<string>) => GoogleAdminClient {
  return (token) => ({
    listUsers: async () => {
      seen.push(await token());

      return {
        users: [
          {
            id: "g1",
            primaryEmail: "ana@acme.test",
            name: { fullName: "Ana" },
            isEnrolledIn2Sv: false,
            isEnforcedIn2Sv: false,
            isAdmin: true,
          },
        ],
        nextPageToken: null,
      };
    },
    getUser: async () => null,
    listRoles: async () => [],
    listRoleAssignments: async () => [],
  });
}

async function connectGoogle(tokens: TokenAnswer, seen: string[] = []) {
  const built = setup(seed(), {
    fetch: googleToken(tokens),
    googleAdmin: fakeGoogle(seen),
  });

  const start = await ok(built.service.start(as("u_admin"), "vnd_google", { access: "read" }));

  if (start.kind !== "redirect") throw new Error("Expected a redirect");

  const state = new URL(start.url).searchParams.get("state");

  const page = await exec(
    built.service.callback("u_admin", { state, code: "code-1", iss: null, error: null }),
  );

  return { ...built, start, page, seen };
}

describe("connect rules (spec 9.1.3, 12)", () => {
  test("a workspace entry is connected by owners and admins, not by members", async () => {
    const { service } = setup(seed());

    expect((await ok(service.start(as("u_owner"), "vnd_aws", {}))).kind).toBe("aws-role");
    expect((await ok(service.start(as("u_admin"), "vnd_aws", {}))).kind).toBe("aws-role");
    expect((await failure(service.start(as("u_member"), "vnd_aws", {}))).name).toBe("Forbidden");
    expect(
      (await failure(service.startPersonal(as("u_member"), { integration: "google-workspace" })))
        .name,
    ).toBe("Forbidden");
  });

  test("a personal entry is connected by any member, for their own account", async () => {
    const { service } = setup(seed());

    // Granola's MCP server is not reachable in tests; the rule passes before the network call.
    const started = await failure(service.start(as("u_member"), "vnd_granola", {}));

    expect(started.name).toBe("UpstreamUnavailable");
  });

  test("a vendor with no integration has no connect; a non-member has no workspace", async () => {
    const { service } = setup(seed());

    expect((await failure(service.start(as("u_owner"), "vnd_t3", {}))).name).toBe("Invalid");
    expect(
      (await failure(service.start({ userId: "u_stranger", activeWorkspaceId: WS }, "vnd_aws", {})))
        .name,
    ).toBe("NoActiveWorkspace");
    expect((await failure(service.start(as("u_owner"), "vnd_missing", {}))).name).toBe("NotFound");
  });

  test("members see workspace connections and only their own personal ones", async () => {
    const base = seed();
    const now = new Date("2026-12-01T00:00:00Z");

    const row = (id: string, userId: string | null, integration: string, vendorId: string) => ({
      id,
      workspaceId: WS,
      vendorId,
      integration,
      userId,
      key: integration,
      accountKey: "",
      access: "read" as const,
      status: "active" as const,
      lastError: null,
      credentials: "v1.x.y",
      scanIntervalMinutes: null,
      nextScanAt: null,
      lastScanAt: null,
      connectedById: userId,
      createdAt: now,
      updatedAt: now,
    });

    const { service } = setup({
      ...base,
      connections: [
        row("cnx_ws", null, "slack", "vnd_slack"),
        row("cnx_mine", "u_member", "granola", "vnd_granola"),
        row("cnx_theirs", "u_other", "granola", "vnd_granola"),
      ],
    });

    const seen = (await ok(service.list(as("u_member")))).map(({ id }) => id);

    expect(seen).toEqual(["cnx_ws", "cnx_mine"]);

    // Another member's personal connection does not exist for an admin either.
    expect((await failure(service.disconnect(as("u_admin"), "cnx_theirs"))).name).toBe("NotFound");
    expect(
      (await failure(service.update(as("u_admin"), "cnx_theirs", { access: "write" }))).name,
    ).toBe("NotFound");

    // A member changes their own personal access, but has no interval or pause there.
    expect(
      (await ok(service.update(as("u_member"), "cnx_mine", { access: "write" }))).txid,
    ).toBeGreaterThan(0);
    expect((await failure(service.update(as("u_member"), "cnx_mine", { paused: true }))).name).toBe(
      "Invalid",
    );

    // A member cannot change or disconnect a workspace connection; an admin can.
    expect(
      (await failure(service.update(as("u_member"), "cnx_ws", { access: "write" }))).name,
    ).toBe("Forbidden");
    expect((await failure(service.disconnect(as("u_member"), "cnx_ws"))).name).toBe("Forbidden");
    expect((await ok(service.disconnect(as("u_member"), "cnx_mine"))).txid).toBeGreaterThan(0);
    expect((await ok(service.disconnect(as("u_admin"), "cnx_ws"))).txid).toBeGreaterThan(0);
  });

  test("custom connectors are added and removed by owners and admins only", async () => {
    const { service, memory } = setup(seed());
    const input = { name: "Notes", url: "https://mcp.notes.example/mcp" };

    expect((await failure(service.addCustom(as("u_member"), input))).name).toBe("Forbidden");
    expect((await ok(service.addCustom(as("u_admin"), input))).txid).toBeGreaterThan(0);
    expect(
      (await ok(service.catalog(as("u_member")))).find((entry) => entry.id === "notes"),
    ).toMatchObject({ custom: true, audience: "personal" });
    expect((await failure(service.removeCustom(as("u_member"), "notes"))).name).toBe("Forbidden");
    expect((await ok(service.removeCustom(as("u_owner"), "notes"))).txid).toBeGreaterThan(0);
    expect(memory.state.customs).toEqual([]);
  });

  test("the owner or admin who adds a custom connector picks its audience", async () => {
    const { service } = setup(seed());

    await ok(
      service.addCustom(as("u_admin"), {
        name: "Tracker",
        url: "https://mcp.notes.example/tracker",
        audience: "workspace",
      }),
    );

    expect(
      (await ok(service.catalog(as("u_member")))).find((entry) => entry.id === "tracker"),
    ).toMatchObject({ custom: true, audience: "workspace" });
  });
});

describe("aws-role", () => {
  test("start makes an external id, the role name, the quick-create link and the script", async () => {
    const { service } = setup(seed());
    const { start, externalId } = await startAws(service);

    if (start.kind !== "aws-role") throw new Error("unreachable");

    expect(externalId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(start.role_name).toMatch(/^CompAI-VendorAccess-[a-f0-9]{32}$/);
    expect(start.cloudformation_url).toContain("#/stacks/quickcreate?");
    expect(start.cloudformation_url).toContain(encodeURIComponent(externalId));
    expect(start.cloudshell_script).toContain("arn:aws:iam::999999999999:role/comp-api");
    expect(start.expires_at).toBe("2026-12-03T11:00:00.000Z");
  });

  test("an owner connects AWS: the account, the 24 h interval, the event and the first scan", async () => {
    const { service, memory, enqueued, saved } = await connectAws();
    const [row] = memory.state.connections;

    expect(row).toMatchObject({
      id: saved.connection_id,
      vendorId: "vnd_aws",
      key: "aws",
      accountKey: "123456789012",
      status: "active",
      userId: null,
      scanIntervalMinutes: 1440,
    });
    expect(memory.state.events.map((event) => [event.type, event.subjectId])).toEqual([
      ["vendor.connected", "vnd_aws"],
    ]);
    // The job gets only the connection id and the trigger: never a credential.
    expect(enqueued).toEqual([{ connectionId: saved.connection_id, trigger: "connect" }]);

    const listed = await ok(service.list(as("u_member")));

    expect(listed[0]?.scan_interval_minutes).toBe(1440);
  });

  test("credentials are sealed, and never in what members, shapes or jobs read", async () => {
    const { service, memory, externalId, enqueued } = await connectAws();
    const [row] = memory.state.connections;

    expect(row && isSealed(row.credentials)).toBe(true);
    expect(row?.credentials).not.toContain(externalId);
    expect(JSON.stringify(await ok(service.list(as("u_owner"))))).not.toContain(
      row?.credentials ?? "?",
    );
    expect(JSON.stringify(enqueued)).not.toContain(externalId);

    // The connection shape never selects the column.
    const synced = JSON.stringify(connectionsSync(WS, "u_owner"));

    expect(synced).not.toContain("credentials");
    expect(synced).toContain("account_key");

    const session = await exec(service.scanSession(row?.id ?? ""));

    expect(session?.credential).toEqual({ kind: "aws-role", roleArn: ROLE, externalId });
    expect(session?.provider).toBe("aws");
  });

  test("refuses a role that does not require the external id", async () => {
    const roles: FakeRole[] = [];
    const { service, memory } = setup(seed(), { sts: fakeSts(roles) });
    const { start, externalId } = await startAws(service);

    roles.push({ arn: ROLE, externalId, requiresExternalId: false });

    const refused = await failure(
      service.complete(as("u_owner"), start.connection_id, { kind: "aws-role", role_arn: ROLE }),
    );

    expect(refused.name).toBe("Invalid");
    expect(refused.message).toContain("External ID");
    expect(memory.state.connections).toEqual([]);
  });

  test("refuses a role in a platform account before asking AWS", async () => {
    const roles: FakeRole[] = [];
    const sts = fakeSts(roles);
    const { service } = setup(seed(), { sts });
    const { start, externalId } = await startAws(service);
    const platformRole = "arn:aws:iam::999999999999:role/CompAI-VendorAccess-x";

    roles.push({ arn: platformRole, externalId });

    const refused = await failure(
      service.complete(as("u_owner"), start.connection_id, {
        kind: "aws-role",
        role_arn: platformRole,
      }),
    );

    expect(refused.message).toContain("Comp AI account");
    expect(sts.assumed).toEqual([]);
  });

  test("refuses a role AWS refuses, and a connect started by someone else", async () => {
    const { service, advance } = setup(seed(), { sts: fakeSts([]) });
    const { start } = await startAws(service);

    // AWS is asked a few times, 2 s apart, while a new role propagates: the clock moves on.
    const refusing = settle(
      failure(
        service.complete(as("u_owner"), start.connection_id, { kind: "aws-role", role_arn: ROLE }),
      ),
      advance,
    );

    expect((await refusing).message).toContain("AWS refused");
    expect(
      (
        await failure(
          service.complete(as("u_admin"), start.connection_id, {
            kind: "aws-role",
            role_arn: ROLE,
          }),
        )
      ).name,
    ).toBe("NotFound");
  });

  test("a second AWS account gets the key aws-2", async () => {
    const { service, memory, roles } = await connectAws();
    const second = await startAws(service);
    const other = "arn:aws:iam::210987654321:role/CompAI-VendorAccess-y";

    roles.push({ arn: other, externalId: second.externalId });

    await ok(
      service.complete(as("u_owner"), second.start.connection_id, {
        kind: "aws-role",
        role_arn: other,
      }),
    );

    expect(memory.state.connections.map((row) => [row.key, row.accountKey])).toEqual([
      ["aws", "123456789012"],
      ["aws-2", "210987654321"],
    ]);
  });
});

describe("needs reconnect", () => {
  test("a lost connection records one vendor.connection_lost and stops; a reconnect restores it", async () => {
    const { service, memory, roles } = await connectAws();
    const [row] = memory.state.connections;
    const id = row?.id ?? "";

    await exec(service.lost(id, "assume_failed", "AWS refused the role."));
    await exec(service.lost(id, "assume_failed", "AWS refused the role again."));

    expect(memory.state.connections[0]).toMatchObject({
      status: "needs_reconnect",
      lastError: "AWS refused the role.",
    });
    expect(memory.state.events.filter((event) => event.type === "vendor.connection_lost")).toEqual([
      expect.objectContaining({
        subjectId: "vnd_aws",
        dedupeKey: `lost:${id}:2026-12-03T10:00:00.000Z`,
        payload: { connectionId: id, integration: "aws", code: "assume_failed" },
      }),
    ]);
    expect(await exec(service.scanSession(id))).toBeNull();
    expect((await failure(service.scan(as("u_member"), id))).message).toContain("Reconnect");

    const again = await startAws(service, "u_admin", id);

    // The script updates the role's trust to the new external id.
    roles.splice(0, roles.length, { arn: ROLE, externalId: again.externalId });
    await ok(service.complete(as("u_admin"), id, { kind: "aws-role", role_arn: ROLE }));

    expect(memory.state.connections).toHaveLength(1);
    expect(memory.state.connections[0]).toMatchObject({ id, status: "active", lastError: null });
    expect(memory.state.events.at(-1)?.type).toBe("vendor.connected");
  });

  test("the error is cut to 300 characters", async () => {
    const { service, memory } = await connectAws();

    await exec(service.lost(memory.state.connections[0]?.id ?? "", "signed_out", "x".repeat(500)));

    expect(memory.state.connections[0]?.lastError).toHaveLength(300);
  });
});

describe("update, pause and scan", () => {
  test("the interval is 1 h to 30 d, only for scan entries, and moves the next scan", async () => {
    const { service, memory } = await connectAws();
    const id = memory.state.connections[0]?.id ?? "";

    expect(
      (await failure(service.update(as("u_owner"), id, { scan_interval_minutes: 30 }))).name,
    ).toBe("Invalid");
    await ok(service.update(as("u_owner"), id, { scan_interval_minutes: 360 }));
    expect(memory.state.connections[0]?.scanIntervalMinutes).toBe(360);

    await ok(service.update(as("u_admin"), id, { paused: true }));
    expect(memory.state.connections[0]?.status).toBe("paused");
    expect((await failure(service.scan(as("u_member"), id))).message).toContain("Resume");

    await ok(service.update(as("u_admin"), id, { paused: false }));
    expect(memory.state.connections[0]?.status).toBe("active");
  });

  test("a lost connection is neither paused nor resumed: only a reconnect brings it back", async () => {
    const { service, memory } = await connectAws();
    const id = memory.state.connections[0]?.id ?? "";

    await exec(service.lost(id, "assume_failed", "AWS refused the role."));

    for (const paused of [true, false]) {
      // oxlint-disable-next-line no-await-in-loop -- a pause, then a resume.
      expect((await failure(service.update(as("u_owner"), id, { paused }))).message).toContain(
        "Reconnect",
      );
    }

    expect(memory.state.connections[0]?.status).toBe("needs_reconnect");
    expect(await exec(service.scanSession(id))).toBeNull();
  });

  test("any member presses Scan now; the scan queue gets the connection id only", async () => {
    const { service, memory, enqueued } = await connectAws();
    const id = memory.state.connections[0]?.id ?? "";

    const started = await ok(service.scan(as("u_member"), id));

    expect(started).toEqual({ scan_id: "vsc_2", active: false, txid: 1 });
    expect(enqueued.at(-1)).toEqual({ connectionId: id, trigger: "manual" });
  });

  test("disconnect deletes the row and records vendor.disconnected", async () => {
    const { service, memory } = await connectAws();
    const id = memory.state.connections[0]?.id ?? "";

    await ok(service.disconnect(as("u_owner"), id));

    expect(memory.state.connections).toEqual([]);
    expect(memory.state.events.at(-1)).toMatchObject({
      type: "vendor.disconnected",
      subjectId: "vnd_aws",
      payload: { connectionId: id, integration: "aws" },
    });
  });
});

describe("oauth entries and the gateway (spec 9.1.4)", () => {
  test("Google Workspace: the authorize URL names its scopes; the callback saves the connection", async () => {
    const { start, page, memory } = await connectGoogle({
      access_token: "google-access",
      refresh_token: "google-refresh",
      expires_in: 3600,
    });

    if (start.kind !== "redirect") throw new Error("unreachable");

    const url = new URL(start.url);

    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("scope")).toContain("admin.directory.user.readonly");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(page.searchParams.get("connected")).toBe("google-workspace");
    expect(memory.state.connections[0]).toMatchObject({
      key: "google-workspace",
      userId: null,
      access: "read",
    });
  });

  test("the gateway gives native Google Workspace tools, read-only, without the token", async () => {
    const seen: string[] = [];

    const { service } = await connectGoogle(
      { access_token: "google-access", refresh_token: "google-refresh", expires_in: 3600 },
      seen,
    );

    const [connection] = await exec(
      service.gatewayConnections({ userId: "u_member", workspaceId: WS }),
    );

    if (!connection) throw new Error("Expected the Google Workspace connection");

    const tools = await listConnectionTools(connection);

    expect(connection.key).toBe("google-workspace");
    expect(tools.map((tool) => [tool.name, tool.annotations?.readOnlyHint])).toEqual([
      ["list_users", true],
      ["list_admin_roles", true],
      ["get_user_admin_roles", true],
    ]);

    const result = await callConnectionTool(connection, "list_users", {});
    const text = JSON.stringify(result);

    expect(text).toContain("two_step_enrolled");
    expect(text).not.toContain("google-access");
    expect(text).not.toContain("google-refresh");
    expect(seen).toEqual(["google-access"]);

    // A non-member gets nothing.
    expect(
      await exec(service.gatewayConnections({ userId: "u_stranger", workspaceId: WS })),
    ).toEqual([]);
  });

  test("an expired token refreshes; a refused refresh needs a reconnect", async () => {
    const { service, memory } = await connectGoogle({
      access_token: "google-access",
      refresh_token: "google-refresh",
      expires_in: 0,
    });

    const [connection] = await exec(
      service.gatewayConnections({ userId: "u_admin", workspaceId: WS }),
    );

    if (!connection) throw new Error("Expected the connection");

    // The token endpoint answers the refresh with the same fake answer: still expired, but valid.
    expect((await callConnectionTool(connection, "list_users", {})).isError).not.toBe(true);

    const refused = setup(seed(), {
      fetch: async () => Response.json({ error: "invalid_grant" }, { status: 400 }),
      googleAdmin: fakeGoogle([]),
    });

    refused.memory.state.connections.push({ ...(memory.state.connections[0] ?? never()) });
    refused.memory.state.members.push(...(seed().members ?? []));
    refused.memory.state.vendors.push(...(seed().vendors ?? []));

    const [lost] = await exec(
      refused.service.gatewayConnections({ userId: "u_admin", workspaceId: WS }),
    );

    await expect(callConnectionTool(lost ?? never(), "list_users", {})).rejects.toThrow();
    await Bun.sleep(20);

    expect(refused.memory.state.connections[0]?.status).toBe("needs_reconnect");
    expect(refused.memory.state.events.map((event) => event.type)).toEqual([
      "vendor.connection_lost",
    ]);
  });

  test("Slack: one connection per team, the second team's tools under slack-2", async () => {
    const posted: string[] = [];
    let answer: TokenAnswer = {};

    const slackApi = (token: string): SlackApi => ({
      postToChannel: async () => {
        posted.push(`chat.postMessage:${token}`);

        return { ok: true, channel: "C1", ts: "1.0" };
      },
      listChannels: async () => ({ ok: true, channels: [] }),
    });

    const { service, memory } = setup(seed(), {
      slackApi,
      fetch: (input, init) => googleToken(answer)(input, init),
    });

    const install = async (team: string, token: string) => {
      answer = { ok: true, access_token: token, team: { id: team }, authed_user: { id: "U1" } };

      const start = await ok(service.start(as("u_owner"), "vnd_slack", { access: "write" }));

      if (start.kind !== "redirect") throw new Error("Expected a redirect");

      expect(new URL(start.url).searchParams.get("scope")).toBe(
        "chat:write,im:history,files:write",
      );

      await exec(
        service.callback("u_owner", {
          state: new URL(start.url).searchParams.get("state"),
          code: "c",
          iss: null,
          error: null,
        }),
      );
    };

    await install("T1", "xoxb-one");
    await install("T2", "xoxb-two");

    expect(memory.state.connections.map((row) => [row.key, row.accountKey])).toEqual([
      ["slack", "T1"],
      ["slack-2", "T2"],
    ]);
    // The installer is linked to each team.
    expect(
      memory.state.slackMembers.map((row) => [row.teamId, row.slackUserId, row.userId]),
    ).toEqual([
      ["T1", "U1", "u_owner"],
      ["T2", "U1", "u_owner"],
    ]);

    const connections = await exec(
      service.gatewayConnections({ userId: "u_member", workspaceId: WS }),
    );

    const two = connections.find((connection) => connection.key === "slack-2");

    if (!two) throw new Error("Expected slack-2");

    await callConnectionTool(two, "post_message", { channel: "#it", text: "Hello" });

    expect(posted).toEqual(["chat.postMessage:xoxb-two"]);
    expect(await exec(service.slack.botToken("T2"))).toBe("xoxb-two");
    expect(await exec(service.slack.member("T1", "U1"))).toMatchObject({
      userId: "u_owner",
      workspaceId: WS,
    });

    // Personal settings reads whether the viewer linked their own Slack user.
    expect(await exec(service.slack.linked({ userId: "u_owner", activeWorkspaceId: WS }))).toBe(
      true,
    );
    expect(await exec(service.slack.linked({ userId: "u_member", activeWorkspaceId: WS }))).toBe(
      false,
    );

    await exec(service.slack.unlink({ userId: "u_owner", workspaceId: WS }));

    expect(await exec(service.slack.linked({ userId: "u_owner", activeWorkspaceId: WS }))).toBe(
      false,
    );
    expect(
      await failure(service.slack.linked({ userId: "u_owner", activeWorkspaceId: null })),
    ).toMatchObject({ name: "NoActiveWorkspace", message: "Choose a workspace first." });
  });

  test("Link Slack needs the team's workspace connection", async () => {
    const { service, memory } = setup(seed());

    expect(
      await exec(service.slack.link({ userId: "u_member", workspaceId: WS }, "T9", "U9")),
    ).toMatchObject({
      ok: false,
    });
    expect(memory.state.slackMembers).toEqual([]);
  });

  test("a step opens only a workspace connection; a personal one is not grantable", async () => {
    const { service, memory } = await connectGoogle({ access_token: "a", expires_in: 3600 });
    const id = memory.state.connections[0]?.id ?? "";

    expect((await exec(service.stepConnection(WS, id)))?.key).toBe("google-workspace");
    expect(await exec(service.stepConnection("ws_other", id))).toBeNull();

    memory.state.connections.push({
      ...(memory.state.connections[0] ?? never()),
      id: "cnx_personal",
      userId: "u_member",
      key: "granola",
      integration: "granola",
    });

    expect(await exec(service.stepConnection(WS, "cnx_personal"))).toBeNull();

    // An agent step's session reaches no app through the gateway: it carries no grant.
    expect(
      (await exec(service.gatewayConnections({ userId: "u_member", workspaceId: WS }))).length,
    ).toBeGreaterThan(0);
    expect(
      await exec(
        service.gatewayConnections({
          userId: "u_member",
          workspaceId: WS,
          agentOrigin: "workflow",
        }),
      ),
    ).toEqual([]);
  });
});

describe("phase 1 rows", () => {
  test("a legacy credential opens with the old cipher and is sealed again on first read", async () => {
    const now = new Date("2026-11-01T00:00:00Z");

    const { service, memory } = setup(
      {
        ...seed(),
        connections: [
          {
            id: "cnx_slack",
            workspaceId: WS,
            vendorId: "vnd_slack",
            integration: "slack",
            userId: null,
            key: "slack",
            accountKey: "T1",
            access: "write",
            status: "active",
            lastError: null,
            credentials: "legacy-hex",
            scanIntervalMinutes: null,
            nextScanAt: null,
            lastScanAt: null,
            connectedById: null,
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
      {
        legacy: { open: async (value) => (value === "legacy-hex" ? "xoxb-migrated" : "") },
        slackApi: (): SlackApi => ({
          postToChannel: async () => ({ ok: true }),
          listChannels: async () => ({ ok: true }),
        }),
      },
    );

    expect(await exec(service.slack.botToken("T1"))).toBe("xoxb-migrated");
    expect(isSealed(memory.state.connections[0]?.credentials ?? "")).toBe(true);
    // Read again: now from the new format.
    expect(await exec(service.slack.botToken("T1"))).toBe("xoxb-migrated");
  });

  test("at start every phase 1 credential is sealed again, read or not", async () => {
    const now = new Date("2026-11-01T00:00:00Z");

    const row = (id: string, userId: string | null, credentials: string) => ({
      id,
      workspaceId: WS,
      vendorId: "vnd_granola",
      integration: "granola",
      userId,
      key: "granola",
      accountKey: "",
      access: "read" as const,
      status: "paused" as const,
      lastError: null,
      credentials,
      scanIntervalMinutes: null,
      nextScanAt: null,
      lastScanAt: null,
      connectedById: userId,
      createdAt: now,
      updatedAt: now,
    });

    const json = JSON.stringify({ tokens: { access_token: "t", token_type: "Bearer" } });

    const { service, memory } = setup(
      {
        ...seed(),
        connections: [
          row("cnx_a", "u_member", "legacy-a"),
          row("cnx_b", "u_other", "legacy-b"),
          row("cnx_plain", "u_owner", json),
        ],
      },
      {
        legacy: {
          open: async (value) => {
            if (!value.startsWith("legacy-")) throw new Error("not a legacy value");

            return json;
          },
        },
      },
    );

    expect(await exec(service.resealLegacy())).toEqual({ resealed: 2, unreadable: 1 });
    expect(
      memory.state.connections.map((connection) => [
        connection.id,
        isSealed(connection.credentials),
      ]),
    ).toEqual([
      ["cnx_a", true],
      ["cnx_b", true],
      ["cnx_plain", false],
    ]);
    // Nothing is left to seal: a second run changes nothing.
    expect(await exec(service.resealLegacy())).toEqual({ resealed: 0, unreadable: 1 });
  });
});

function never(): never {
  throw new Error("Unexpected missing value");
}
