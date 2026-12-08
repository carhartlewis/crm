import { MailMessages } from "../domains/mail/mail-messages.ts";
import { ComplianceUnavailable } from "../domains/compliance/testing.ts";
import { MailSender } from "../domains/mail/mail-send.ts";
import { MailDrafts } from "../domains/mail/mail-drafts.ts";
import { MemoryBackend } from "../domains/memory/memory-backend.ts";
import { MemoryCopies, noCopies } from "../domains/memory/memory-copies.ts";
import { MemoryDirectory } from "../domains/memory/memory-directory.ts";
import { MemoryMirror } from "../domains/memory/memory-mirror.ts";
import { createMemoryMirror } from "../domains/memory/memory-mirror-memory.ts";
import { createImageCache, createChatFiles, createMemoryStorage } from "@comp/core/storage";
import { SessionUser } from "@comp/core/api";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { createMemoryKv } from "@comp/core/kv";
import { afterAll, describe, expect, test } from "bun:test";
import { Effect, Layer, Option } from "effect";
import { StoreError } from "../platform/failures.ts";
import { HttpRouter, HttpServer } from "effect/http";
import { Auth, AuthError, type SessionInfo } from "../domains/auth/auth.ts";
import { ChatAgent } from "../domains/chats/chat-agent.ts";
import { Chats } from "../domains/chats/chats.ts";
import { ChatsJev } from "../domains/chats/chats-jev.ts";
import { ChatsStore } from "../domains/chats/chats-store.ts";
import { createMemoryChatStore } from "../domains/chats/chats-store-memory.ts";
import { CompTools } from "../domains/comp-tools/comp-tools.ts";
import { FactSources } from "../domains/intel/fact-sources-adapter.ts";
import { Intel } from "../domains/intel/intel.ts";
import { IntelStore } from "../domains/intel/intel-store.ts";
import { createMemoryIntelStore } from "../domains/intel/intel-store-memory.ts";
import { ChatFiles, Images } from "../platform/images.ts";
import { Memory } from "../domains/memory/memory.ts";
import { createMemoryDirectory } from "../domains/memory/memory-directory-memory.ts";
import { Connections } from "../domains/connections/connections.ts";
import { memoryConnections } from "../domains/connections/testing.ts";
import { recordLayers } from "../domains/records/records-testing.ts";
import { createMemoryFieldStore } from "../domains/fields/fields-store-memory.ts";
import { Fields } from "../domains/fields/fields.ts";
import { FieldStore } from "../domains/fields/fields-store.ts";
import { Kv } from "../platform/kv.ts";
import { WorkflowEngine } from "../domains/workflows/engine/workflow-engine.ts";
import { StepTool } from "../domains/workflows/workflow-step-tool.ts";
import { fakeEngine, workflowsLayer } from "../domains/workflows/testing.ts";
import { createMemoryWorkflowAdminStore } from "../domains/workflows/workflow-admin-store-memory.ts";
import { Usage } from "../domains/usage/usage.ts";
import { UsageStore } from "../domains/usage/usage-store.ts";
import { emptyUsage } from "../domains/usage/usage-store-memory.ts";
import { Electric, makeElectric } from "../platform/electric.ts";
import { createMemorySkillStore } from "../domains/skills/skills-store-memory.ts";
import { Skills } from "../domains/skills/skills.ts";
import { SkillsSh } from "../domains/skills/skills-sh.ts";
import { skillsShAdapter } from "../domains/skills/skills-sh-adapter.ts";
import { SkillsStore } from "../domains/skills/skills-store.ts";
import { loopbackUrl } from "./desktop.ts";
import { Routes } from "./routes.ts";
import { Money } from "../domains/money/money.ts";
import { MoneyStore } from "../domains/money/money-store.ts";
import { createMemoryMoneyStore } from "../domains/money/money-store-memory.ts";
import { RatesSource } from "../domains/money/rates-source.ts";
import { SavedViews } from "../domains/saved-views/saved-views.ts";
import { SavedViewStore } from "../domains/saved-views/saved-views-store.ts";
import { createMemorySavedViewStore } from "../domains/saved-views/saved-views-store-memory.ts";
import { Tracking } from "../domains/tracking/tracking.ts";
import { TrackingStore } from "../domains/tracking/tracking-store.ts";
import { memoryTrackingStore } from "../domains/tracking/tracking-store-memory.ts";

const alice = new SessionUser({
  id: "user_1",
  name: "Alice",
  email: "alice@example.com",
  emailVerified: true,
  image: null,
});

// Sessions by cookie: Alice acts in ws_a (a member); "nows" has no active workspace; "intruder"
// claims ws_a without a membership.
const sessions = new Map<string, SessionInfo>([
  ["session=valid", { user: alice, activeWorkspaceId: "ws_a" }],
  ["session=nows", { user: alice, activeWorkspaceId: null }],
  // Bob, Alice's teammate in ws_a, reads her chats only while she shares them (ADR 0066).
  [
    "session=teammate",
    {
      user: new SessionUser({ ...alice, id: "user_3", name: "Bob", email: "bob@example.com" }),
      activeWorkspaceId: "ws_a",
    },
  ],
  [
    "session=intruder",
    {
      user: new SessionUser({ ...alice, id: "user_2", email: "mallory@example.com" }),
      activeWorkspaceId: "ws_a",
    },
  ],
]);

// Fake better-auth: a known session cookie resolves to its session, "broken" simulates a store
// outage, and `/api/auth/*` echoes the path so the mount can be asserted.
const FakeAuth = Layer.succeed(
  Auth,
  Auth.of({
    setMailConnection: () => Effect.void,
    googleTokens: () => Effect.die(new Error("Unexpected mail access")),
    handler: (request) =>
      Effect.succeed(
        Response.json({ handledBy: "better-auth", path: new URL(request.url).pathname }),
      ),
    session: (headers) => {
      const cookie = headers.get("cookie") ?? "";

      if (cookie.includes("broken")) return Effect.fail(new AuthError({ cause: "redis down" }));

      return Effect.succeed(Option.fromNullishOr(sessions.get(cookie)));
    },
    // The gateway is covered in connections.test.ts; here every MCP request is unauthenticated.
    authorizeMcp: () =>
      Effect.succeed({ passed: false, response: new Response(null, { status: 401 }) }),
    desktopStart: (start, ip) =>
      Effect.succeed(
        new Response(null, {
          status: 302,
          headers: {
            location: `https://accounts.google.test/?port=${start.port}&ip=${ip}`,
            "set-cookie": "state=s1",
          },
        }),
      ),
    desktopFinish: (headers, callback, oauthError) =>
      Effect.succeed(
        Response.redirect(
          loopbackUrl(
            callback,
            oauthError
              ? { error: oauthError }
              : headers.get("cookie")
                ? { code: "code_1" }
                : { error: "not_signed_in" },
          ).href,
          302,
        ),
      ),
  }),
);

// Companies and records from their layers over one memory store, with no after-commit work.
const { memory, layer: RecordServices } = recordLayers({ members: ["ws_a:user_1"] });

// Chats from their layer over a memory store, with the agent and Jev off.
const chatsMemory = createMemoryChatStore(["ws_a:user_1", "ws_a:user_3"], { user_1: "Alice" });

const FakeChats = Chats.layer.pipe(
  Layer.provide([
    Layer.succeed(ChatsStore, chatsMemory.store),
    Layer.succeed(ChatAgent, null),
    Layer.succeed(ChatsJev, null),
    Layer.succeed(Kv, createMemoryKv()),
    Layer.succeed(ChatFiles, createChatFiles({ storage: createMemoryStorage() })),
  ]),
);

// Fake Electric: records each upstream URL and answers like Electric's initial snapshot.
const electricCalls: URL[] = [];

const FakeElectric = Layer.succeed(
  Electric,
  makeElectric({
    url: new URL("http://electric.test"),
    secret: "electric-secret",
    fetch: async (url) => {
      electricCalls.push(url);

      if (url.searchParams.get("offset") === "boom") throw new Error("connection refused");

      return new Response('[{"headers":{"control":"up-to-date"}}]', {
        status: url.searchParams.get("handle") === "gone" ? 409 : 200,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "public, max-age=604800, s-maxage=3600",
          "access-control-allow-origin": "*",
          "electric-handle": "h-1",
          "electric-offset": "0_0",
        },
      });
    },
  }),
);

// Connections are covered in connections.test.ts; here they only complete the route layer.
const FakeConnections = Layer.succeed(Connections, memoryConnections().service);

const fieldsMemory = createMemoryFieldStore({ members: ["ws_a:user_1"] });

// Alice is a plain member of ws_a: she changes workspace workflows, not system ones.
const workflowsMemory = createMemoryWorkflowAdminStore({
  members: [["ws_a", "user_1", "member"]],
  users: [["user_1", "Alice", "alice@example.com"]],
});

workflowsMemory.putWorkflow({
  id: "wfk_system",
  workspaceId: "ws_a",
  ownerKind: "system",
  presetKey: "research-company",
  presetVersion: 1,
  customizedAt: null,
  name: "Research new companies",
  description: "",
  status: "active",
  draftDefinition: null,
  draftRevision: 1,
  activeVersionId: null,
  suspendedReason: null,
  createdBy: null,
});

const presetRuns: unknown[] = [];

/** The engine `Workflows` and the routes share: it records the fill runs it starts. */
const engine = fakeEngine({
  startRun: () => Effect.succeed({ runId: "wfr_1", existing: false }),
  startPresetRun: (input) => {
    presetRuns.push(input);

    return Effect.succeed({ runId: "wfr_fill", existing: presetRuns.length > 1 });
  },
  settle: () => Effect.succeed({ ok: false, status: 404, message: "Run not found" }),
});

/** What the mail fakes answer: the mail store is down. */
const mailUnavailable = new StoreError({ operation: "mail", cause: "Unavailable" });

const app = HttpRouter.toWebHandler(
  Routes.pipe(
    Layer.provide([
      ComplianceUnavailable,
      FakeAuth,
      Layer.succeed(MailMessages, {
        read: () => Effect.succeed({ text: null, html: null }),
        many: () => Effect.succeed(new Map()),
      }),
      Layer.succeed(MailSender, {
        send: () => Effect.succeed({ ok: false, message: "Unavailable" }),
      }),
      Layer.succeed(MailDrafts, {
        reply: () => Effect.fail(mailUnavailable),
        get: () => Effect.fail(mailUnavailable),
        save: () => Effect.fail(mailUnavailable),
      }),
      RecordServices,
      Fields.layer.pipe(Layer.provide(Layer.succeed(FieldStore, fieldsMemory.store))),
      workflowsLayer(workflowsMemory.store, { engine }),
      Layer.succeed(WorkflowEngine, engine),
      Layer.succeed(StepTool, {
        handle: () =>
          Effect.succeed({ ok: false, error: "No step tool in tests.", code: "unavailable" }),
      }),
      Layer.succeed(Kv, createMemoryKv()),
      Usage.layer.pipe(Layer.provide(Layer.succeed(UsageStore, emptyUsage))),
      FakeChats,
      Intel.layer.pipe(
        Layer.provide([
          Layer.succeed(IntelStore, createMemoryIntelStore(["ws_a:user_1"]).store),
          Layer.succeed(FactSources, { judge: null, photos: null, checks: null }),
        ]),
      ),
      Layer.succeed(CompTools, {
        forCaller: () => [],
        toolsFor: () => [],
        contextFor: () => Effect.succeed(null),
      }),
      FakeElectric,
      FakeConnections,
      Skills.layer.pipe(
        Layer.provide([
          Layer.succeed(SkillsStore, createMemorySkillStore([]).store),
          Layer.succeed(SkillsSh, skillsShAdapter(createMemoryKv())),
        ]),
      ),
      Layer.succeed(Images, createImageCache({ storage: createMemoryStorage() })),
      Layer.succeed(ChatFiles, createChatFiles({ storage: createMemoryStorage() })),
      // Money and saved views are covered in money.test.ts and saved-views.test.ts.
      Money.layer.pipe(
        Layer.provide([
          Layer.succeed(MoneyStore, createMemoryMoneyStore([]).store),
          Layer.succeed(RatesSource, { fetch: () => Effect.succeed({}) }),
        ]),
      ),
      SavedViews.layer.pipe(
        Layer.provide(Layer.succeed(SavedViewStore, createMemorySavedViewStore([]).store)),
      ),
      Tracking.layer.pipe(
        Layer.provide(Layer.succeed(TrackingStore, memoryTrackingStore({ members: [] }).store)),
      ),
      // Memory is covered in Memory.test.ts; here it is off.
      Memory.layer.pipe(
        Layer.provide([
          Layer.succeed(MemoryBackend, { prefix: "test", store: null, research: null }),
          Layer.succeed(MemoryDirectory, createMemoryDirectory({})),
          Layer.succeed(MemoryMirror, createMemoryMirror().mirror),
          Layer.succeed(MemoryCopies, noCopies),
          Layer.succeed(Kv, createMemoryKv()),
        ]),
      ),
      HttpServer.layerServices,
    ]),
  ),
  {
    disableLogger: true,
  },
);

afterAll(() => app.dispose());

const get = (path: string, cookie?: string) =>
  app.handler(new Request(`http://api.test${path}`, { headers: cookie ? { cookie } : {} }));

type Body = Record<string, string | boolean | null>;

const send = (method: string, path: string, cookie: string, body?: Body) =>
  app.handler(
    new Request(`http://api.test${path}`, {
      method,
      headers: { cookie, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

describe("api routes", () => {
  test("health is public", async () => {
    expect((await get("/api/health")).status).toBe(204);
  });

  test("me returns the session user", async () => {
    const response = await get("/api/account/me", "session=valid");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: "user_1",
      name: "Alice",
      email: "alice@example.com",
      emailVerified: true,
      image: null,
    });
  });

  test("the device agent's endpoints take its token, never a session cookie", async () => {
    expect((await get("/api/device-agent/me", "session=valid")).status).toBe(401);
    expect((await get("/api/device-agent/me")).status).toBe(401);
  });

  test("me rejects a missing session with 401", async () => {
    const response = await get("/api/account/me");

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ _tag: "Unauthorized", message: "Not signed in" });
  });

  test("a session store failure is a 401, not a 500", async () => {
    expect((await get("/api/account/me", "session=broken")).status).toBe(401);
  });

  test("better-auth owns /api/auth/*", async () => {
    const response = await get("/api/auth/get-session");

    expect(await response.json()).toEqual({
      handledBy: "better-auth",
      path: "/api/auth/get-session",
    });
  });

  test("desktop sign-in redirects to Google and forwards better-auth's state cookie", async () => {
    const response = await get(
      `/api/desktop/google?port=51234&state=abcdefghijklmnop&challenge=${"c".repeat(43)}`,
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toStartWith(
      "https://accounts.google.test/?port=51234",
    );
    expect(response.headers.get("set-cookie")).toBe("state=s1");
  });

  test("desktop callback redirects to the app's loopback with a single-use code", async () => {
    const response = await get(
      "/api/desktop/callback?port=51234&state=abcdefghijklmnop",
      "session=valid",
    );

    expect(response.headers.get("location")).toBe(
      "http://127.0.0.1:51234/callback?state=abcdefghijklmnop&code=code_1",
    );
  });

  test("desktop routes reject a malformed handoff", async () => {
    const queries = [
      "port=80&state=abcdefghijklmnop",
      "port=51234&state=short",
      "state=abcdefghijklmnop",
    ];

    const responses = await Promise.all(
      queries.flatMap((query) => [
        get(`/api/desktop/google?${query}`),
        get(`/api/desktop/callback?${query}`),
      ]),
    );

    expect(responses.map((response) => response.status)).toEqual(responses.map(() => 400));
  });
});

describe("companies api", () => {
  test("create, update and delete return the write's txid", async () => {
    const id = crypto.randomUUID();

    const created = await send("POST", "/api/companies", "session=valid", {
      id,
      name: " Acme ",
      domain: "https://www.acme.com",
    });

    expect(created.status).toBe(200);
    expect(await created.json()).toEqual({ txid: expect.any(Number) });
    expect(memory.rows().get(id)).toMatchObject({
      name: "Acme",
      domain: "acme.com",
      workspaceId: "ws_a",
    });

    const updated = await send("PATCH", `/api/companies/${id}`, "session=valid", { domain: null });

    expect(updated.status).toBe(200);
    expect(memory.rows().get(id)?.domain).toBeNull();

    expect((await send("DELETE", `/api/companies/${id}`, "session=valid")).status).toBe(200);
    expect(memory.rows().has(id)).toBe(false);
  });

  test("typed errors map to 400, 401, 403 and 404", async () => {
    const id = crypto.randomUUID();
    const body = { id, name: "Acme", domain: null };

    const invalid = await send("POST", "/api/companies", "session=valid", { ...body, name: "" });

    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ _tag: "Invalid" });
    expect((await send("POST", "/api/companies", "", body)).status).toBe(401);
    expect((await send("POST", "/api/companies", "session=nows", body)).status).toBe(403);
    expect((await send("POST", "/api/companies", "session=intruder", body)).status).toBe(403);

    const missing = await send("PATCH", `/api/companies/${id}`, "session=valid", { name: "B" });

    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ _tag: "NotFound" });
  });
});

describe("companies shape proxy", () => {
  const path = "/api/shapes/companies";

  test("requires a session", async () => {
    const response = await get(`${path}?workspace=ws_a&offset=-1`);

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  test("requires ?workspace= to be the session's active workspace with a membership", async () => {
    const before = electricCalls.length;

    for (const [query, cookie] of [
      ["offset=-1", "session=valid"],
      ["workspace=ws_b&offset=-1", "session=valid"],
      ["workspace=ws_a&offset=-1", "session=nows"],
      ["workspace=ws_a&offset=-1", "session=intruder"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each case is independent and small.
      expect((await get(`${path}?${query}`, cookie)).status).toBe(403);
    }

    expect(electricCalls.length).toBe(before);
  });

  test("proxies a fixed, workspace-filtered shape and makes caching private", async () => {
    const response = await get(
      `${path}?workspace=ws_a&offset=-1&table=user&where=true&secret=x&params%5B1%5D=ws_b`,
      "session=valid",
    );

    const upstream = electricCalls.at(-1);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('[{"headers":{"control":"up-to-date"}}]');
    expect(Object.fromEntries(upstream?.searchParams ?? [])).toEqual({
      offset: "-1",
      table: "company",
      where: "workspace_id = $1",
      "params[1]": "ws_a",
      secret: "electric-secret",
    });
    expect(response.headers.get("electric-handle")).toBe("h-1");
    expect(response.headers.get("cache-control")).toBe("private, max-age=604800");
    expect(response.headers.get("vary")).toBe("Cookie");
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("passes Electric's error status through, and reports an unreachable Electric as 502", async () => {
    expect(
      (await get(`${path}?workspace=ws_a&offset=0_0&handle=gone`, "session=valid")).status,
    ).toBe(409);
    expect((await get(`${path}?workspace=ws_a&offset=boom`, "session=valid")).status).toBe(502);
  });
});

describe("live directory, mailbox, drafts and website activity", () => {
  test("binds directory and mail metadata to the caller and visits to the selected record", async () => {
    const company = createId(ID_PREFIXES.company);

    const checks = [
      ["workspace-directory", "workspace", "id,name,website,logo"],
      ["directory-users", "user", "id,name,image"],
      ["mailbox-status", "mailbox", "id,status,updated_at,granted_scopes"],
      ["draft-status", "outbound_email", "id,status,updated_at"],
      [
        "company-visits",
        "website_visit",
        "id,path,referrer,utm_source,utm_medium,utm_campaign,occurred_at",
      ],
    ] as const;

    for (const [path, table, columns] of checks) {
      // oxlint-disable-next-line no-await-in-loop -- inspect the captured request for each route in turn.
      const response = await get(
        `/api/shapes/${path}?workspace=ws_a&record=${company}&offset=-1`,
        "session=valid",
      );

      expect(response.status).toBe(200);

      const params = electricCalls.at(-1)?.searchParams;

      expect(params?.get("table")).toBe(table);
      expect(params?.get("columns")).toBe(columns);

      const userScoped = path === "workspace-directory" || path === "mailbox-status";
      expect(params?.get("params[1]")).toBe(userScoped ? "user_1" : "ws_a");

      if (path === "draft-status") expect(params?.get("params[2]")).toBe("user_1");

      if (path === "company-visits") expect(params?.get("params[2]")).toBe(company);
    }

    expect(
      (await get("/api/shapes/contact-visits?workspace=ws_a&offset=-1", "session=valid")).status,
    ).toBe(400);
  });
});

describe("one-run shape proxy (ADR 0042)", () => {
  const run = createId(ID_PREFIXES.workflow_run);

  test("binds the workspace and the run on the server", async () => {
    const response = await get(
      `/api/shapes/workflow-run-steps?workspace=ws_a&run=${run}&offset=-1&params%5B1%5D=ws_b`,
      "session=valid",
    );

    const upstream = Object.fromEntries(electricCalls.at(-1)?.searchParams ?? []);

    expect(response.status).toBe(200);
    expect(upstream).toMatchObject({
      table: "workflow_step_run",
      where: "workspace_id = $1 AND run_id = $2",
      "params[1]": "ws_a",
      "params[2]": run,
    });
    expect(upstream["run"]).toBeUndefined();
    expect(upstream["columns"]?.split(",")).toEqual(
      expect.arrayContaining(["output", "log", "resume_state"]),
    );
  });

  test("refuses a missing or malformed run id before Electric, after the session", async () => {
    const before = electricCalls.length;

    for (const query of ["", "&run=nope", "&run=wf_0123456789abcdefghijABCD"]) {
      // oxlint-disable-next-line no-await-in-loop -- each case is independent and small.
      const response = await get(
        `/api/shapes/workflow-run-items?workspace=ws_a&offset=-1${query}`,
        "session=valid",
      );

      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }

    expect(
      (await get(`/api/shapes/workflow-run-items?workspace=ws_a&run=${run}&offset=-1`)).status,
    ).toBe(401);
    expect(electricCalls.length).toBe(before);
  });
});

describe("chat files", () => {
  test("only someone who can see the chat attaches a file to it", async () => {
    // Alice is a member of ws_a, but no chat with this id is hers.
    const chat = createId(ID_PREFIXES.chat);

    const confirm = await send("POST", `/api/chats/${chat}/files/confirm`, "session=valid", {
      filename: "notes.txt",
      url: "https://files.test/notes.txt",
    });

    expect(confirm.status).toBe(404);
    expect(await confirm.json()).toMatchObject({ _tag: "NotFound" });

    const bytes = await send("POST", `/api/chats/${chat}/files/bytes`, "session=valid", {
      filename: "notes.txt",
      data: new TextEncoder().encode("notes").toBase64(),
    });

    expect(bytes.status).toBe(404);

    const outsider = await send("POST", `/api/chats/${chat}/files/confirm`, "session=intruder", {
      filename: "notes.txt",
      url: "https://files.test/notes.txt",
    });

    expect(outsider.status).toBe(403);
  });
});

describe("a chat shared by link (ADR 0066)", () => {
  test("its starter shares it; a teammate then reads its summary and history", async () => {
    const chat = createId(ID_PREFIXES.chat);

    // The agent is off here, so the chat is put in the store as `create` would.
    await Effect.runPromise(
      chatsMemory.store.transact((tx) =>
        tx.insertChat({
          id: chat,
          workspaceId: "ws_a",
          createdById: "user_1",
          title: "Pipeline",
          sessionId: "ses_http",
          permissionMode: "manual",
        }),
      ),
    );

    const own = await get(`/api/chats/${chat}`, "session=valid");

    expect(own.status).toBe(200);
    expect(await own.json()).toEqual({
      id: chat,
      title: "Pipeline",
      kind: "chat",
      recordKind: null,
      recordId: null,
      createdById: "user_1",
      starterName: "Alice",
      sharedAt: null,
      readOnly: false,
    });

    // Private: the teammate learns nothing, and can't share it.
    expect((await get(`/api/chats/${chat}`, "session=teammate")).status).toBe(404);
    expect((await get(`/api/chats/${chat}/history`, "session=teammate")).status).toBe(404);

    const notTheirs = await send("PUT", `/api/chats/${chat}/share`, "session=teammate", {
      shared: true,
    });

    expect(notTheirs.status).toBe(404);
    expect(await notTheirs.json()).toMatchObject({ _tag: "NotFound" });
    expect(
      (await send("PUT", `/api/chats/${chat}/share`, "session=valid", { shared: "yes" })).status,
    ).toBe(400);

    const shared = await send("PUT", `/api/chats/${chat}/share`, "session=valid", {
      shared: true,
    });

    expect(shared.status).toBe(200);
    expect(await shared.json()).toEqual({ txid: expect.any(Number) });

    const read = await get(`/api/chats/${chat}`, "session=teammate");

    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({
      id: chat,
      starterName: "Alice",
      sharedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      readOnly: true,
    });

    const history = await get(`/api/chats/${chat}/history`, "session=teammate");

    expect(history.status).toBe(200);
    // The starter's session id stays on the server.
    expect(await history.json()).toEqual({
      session: { sessionId: "", streamIndex: 0 },
      events: [],
    });

    // Someone who claims the workspace without a membership still gets nothing.
    expect((await get(`/api/chats/${chat}`, "session=intruder")).status).toBe(403);

    await send("PUT", `/api/chats/${chat}/share`, "session=valid", { shared: false });

    expect((await get(`/api/chats/${chat}`, "session=teammate")).status).toBe(404);
    expect((await get(`/api/chats/${chat}/history`, "session=teammate")).status).toBe(404);
  });

  test("the chats shape syncs the share state but still holds only the person's own chats", async () => {
    const response = await get("/api/shapes/chats?workspace=ws_a&offset=-1", "session=valid");
    const upstream = Object.fromEntries(electricCalls.at(-1)?.searchParams ?? []);

    expect(response.status).toBe(200);
    expect(upstream).toMatchObject({
      table: "chat",
      where: "workspace_id = $1 AND created_by_id = $2",
      "params[1]": "ws_a",
      "params[2]": "user_1",
    });
    expect(upstream["columns"]?.split(",")).toContain("shared_at");
    expect(upstream["columns"]?.split(",")).not.toContain("session_id");
  });
});

describe("fill the rest", () => {
  const fieldId = createId(ID_PREFIXES.field_definition);

  test("refuses to fill a field with no brief: the run would fill nothing", async () => {
    const briefless = createId(ID_PREFIXES.field_definition);

    const created = await send("POST", "/api/fields", "session=valid", {
      id: briefless,
      entity: "company",
      label: "Notes",
      type: "text",
    });

    expect(created.status).toBe(200);

    const estimate = await get(`/api/fields/${briefless}/fill/estimate`, "session=valid");

    expect(estimate.status).toBe(400);
    expect(await estimate.json()).toMatchObject({ message: expect.stringContaining("brief") });
  });

  test("estimates the records to fill, then starts one fill-field run per press", async () => {
    const created = await send("POST", "/api/fields", "session=valid", {
      id: fieldId,
      entity: "company",
      label: "Funding stage",
      type: "text",
      agent_brief: "The latest funding round, such as Series A.",
    });

    expect(created.status).toBe(200);

    for (const id of ["com_a", "com_b", "com_c"]) fieldsMemory.addRecord("company", "ws_a", id);
    fieldsMemory.archiveRecord("company", "ws_a", "com_c");

    const estimate = await get(`/api/fields/${fieldId}/fill/estimate`, "session=valid");

    expect(await estimate.json()).toEqual({
      count: 2,
      max: 2000,
      entity: "company",
      label: "Funding stage",
    });

    const first = await send("POST", `/api/fields/${fieldId}/fill`, "session=valid", {
      pressId: "press_1",
    });

    expect(await first.json()).toEqual({ runId: "wfr_fill", existing: false });
    expect(presetRuns.at(-1)).toMatchObject({
      presetKey: "fill-field",
      kind: "manual",
      input: { field_id: fieldId, refill: false },
      requestKey: `fill:${fieldId}:press_1`,
      dedupeKey: `field:${fieldId}`,
      startedBy: "user_1",
    });

    const second = await send("POST", `/api/fields/${fieldId}/fill`, "session=valid", {
      pressId: "press_2",
    });

    expect(await second.json()).toEqual({ runId: "wfr_fill", existing: true });
  });

  test("refuses more records than one fill allows, with a typed error", async () => {
    for (let index = 0; index < 2001; index += 1)
      fieldsMemory.addRecord("company", "ws_a", `com_many_${index}`);

    const response = await send("POST", `/api/fields/${fieldId}/fill`, "session=valid", {
      pressId: "press_3",
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ _tag: "FillTooLarge", count: 2003, max: 2000 });
  });
});

describe("workflows api", () => {
  test("a member creates and reads a workspace workflow", async () => {
    const id = createId(ID_PREFIXES.workflow);
    const created = await send("POST", "/api/workflows", "session=valid", { id, name: "Welcome" });

    expect(created.status).toBe(200);
    expect(await created.json()).toEqual({ txid: expect.any(Number) });

    const read = await get(`/api/workflows/${id}`, "session=valid");

    expect(await read.json()).toMatchObject({
      id,
      name: "Welcome",
      status: "draft",
      canEdit: true,
    });
  });

  test("a member reads a system workflow but may not pause it", async () => {
    expect((await get("/api/workflows/wfk_system", "session=valid")).status).toBe(200);

    const pause = await send("POST", "/api/workflows/wfk_system/pause", "session=valid");

    expect(pause.status).toBe(403);
    expect(await pause.json()).toMatchObject({ _tag: "Forbidden" });
    expect((await get("/api/workflows/wfk_system", "session=intruder")).status).toBe(403);
    expect((await get("/api/workflows/wfk_none", "session=valid")).status).toBe(404);
  });
});
