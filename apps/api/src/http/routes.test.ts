import { MailMessages } from "../services/mail-messages.ts";
import { ComplianceUnavailable } from "../services/compliance/testing.ts";
import { MailSender } from "../services/mail-send.ts";
import { MailDrafts } from "../services/mail-drafts.ts";
import { noCopies } from "../services/memory-copy.ts";
import { createMemoryMirror } from "../services/memory-mirror-memory.ts";
import { createImageCache, createChatFiles, createMemoryStorage } from "@comp/core/storage";
import { SessionUser } from "@comp/core/api";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { createMemoryKv } from "@comp/core/kv";
import { afterAll, describe, expect, test } from "bun:test";
import { Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { Auth, AuthError, type SessionInfo } from "../services/Auth.ts";
import { Chats, makeChats } from "../services/Chats.ts";
import { createMemoryChatStore } from "../services/chat-store-memory.ts";
import { CompTools } from "../services/comp-tools.ts";
import { Intel, makeIntel } from "../services/Intel.ts";
import { createMemoryIntelStore } from "../services/intel-store-memory.ts";
import { Companies, makeCompanies } from "../services/Companies.ts";
import { ChatFiles, Images } from "../services/Images.ts";
import { makeMemory, Memory } from "../services/Memory.ts";
import { createMemoryDirectory } from "../services/memory-directory-memory.ts";
import { Connections, makeConnections } from "../services/Connections.ts";
import { createMemoryCompanyStore } from "../services/record-store-memory.ts";
import { makeRecords, Records } from "../services/Records.ts";
import { createMemoryFieldStore } from "../services/field-store-memory.ts";
import { Fields, makeFields } from "../services/Fields.ts";
import { Kv } from "../services/Kv.ts";
import { WorkflowEngine } from "../services/WorkflowEngine.ts";
import { makeWorkflows, Workflows } from "../services/Workflows.ts";
import { createMemoryWorkflowAdminStore } from "../services/workflow-admin-store-memory.ts";
import { makeUsage, Usage } from "../services/Usage.ts";
import { emptyUsage } from "../services/usage-store-memory.ts";
import { Electric, makeElectric } from "../services/Electric.ts";
import { createMemorySkillStore } from "../services/skill-store-memory.ts";
import { makeSkills, Skills } from "../services/Skills.ts";
import { loopbackUrl } from "./desktop.ts";
import { Routes } from "./routes.ts";
import { makeMoney, Money } from "../services/Money.ts";
import { createMemoryMoneyStore } from "../services/money-store-memory.ts";
import { createMemorySavedViewStore } from "../services/saved-view-store.ts";
import { makeSavedViews, SavedViews } from "../services/SavedViews.ts";
import { makeTracking, Tracking } from "../services/Tracking.ts";
import { createMemoryTrackingStore } from "../services/tracking-store-memory.ts";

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
    setMailConnection: async () => {},
    googleTokens: async () => {
      throw new Error("Unexpected mail access");
    },
    handler: async (request) =>
      Response.json({ handledBy: "better-auth", path: new URL(request.url).pathname }),
    session: (headers) => {
      const cookie = headers.get("cookie") ?? "";

      if (cookie.includes("broken")) return Effect.fail(new AuthError({ cause: "redis down" }));

      return Effect.succeed(Option.fromNullishOr(sessions.get(cookie)));
    },
    // The gateway is covered in connections.test.ts; here every MCP request is unauthenticated.
    protectMcp: () => async () => new Response(null, { status: 401 }),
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

const memory = createMemoryCompanyStore(["ws_a:user_1"]);
const FakeCompanies = Layer.succeed(Companies, makeCompanies(memory.store));
const FakeRecords = Layer.succeed(Records, makeRecords(memory.store));

const FakeChats = Layer.succeed(
  Chats,
  makeChats(createMemoryChatStore([]).store, null, createMemoryKv()),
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
const FakeConnections = Layer.succeed(
  Connections,
  makeConnections({
    store: {
      isMember: async () => false,
      list: async () => [],
      save: async () => {},
      setAccess: async () => ({ result: null, txid: 1 }),
      setCredentials: async () => {},
      remove: async () => ({ result: false, txid: 1 }),
      customConnectors: async () => [],
      addCustom: async () => ({ result: false, txid: 1 }),
      removeCustom: async () => ({ result: false, txid: 1 }),
    },
    kv: createMemoryKv(),
    cipher: { seal: async (data) => data, open: async (data) => data },
    oauth: { clientName: "CRM", redirectUrl: "http://api.test/api/connections/callback" },
    page: new URL("http://web.test/connections"),
    now: () => new Date(),
    state: () => "state",
    logo: async () => null,
    checkServer: async () => false,
  }),
);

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

const app = HttpRouter.toWebHandler(
  Routes.pipe(
    Layer.provide([
      ComplianceUnavailable,
      FakeAuth,
      Layer.succeed(
        MailMessages,
        Object.assign(async () => ({ text: null, html: null }), { many: async () => new Map() }),
      ),
      Layer.succeed(MailSender, async () => ({ ok: false, message: "Unavailable" })),
      Layer.succeed(MailDrafts, {
        reply: async () => {
          throw Error("Unavailable");
        },
        get: async () => {
          throw Error("Unavailable");
        },
        save: async () => {
          throw Error("Unavailable");
        },
      }),
      FakeCompanies,
      FakeRecords,
      Layer.succeed(Fields, makeFields(fieldsMemory.store)),
      Layer.succeed(
        Workflows,
        makeWorkflows({
          store: workflowsMemory.store,
          engine: {
            startRun: () => Effect.succeed({ runId: "wfr_1", existing: false }),
            cancelRun: () => Effect.succeed({ canceled: false, txid: null }),
          },
          agent: null,
          newId: (kind) => `${kind}_${crypto.randomUUID()}`,
          now: () => new Date(),
          sleep: () => Effect.void,
        }),
      ),
      Layer.succeed(WorkflowEngine, {
        available: true,
        startRun: () => Effect.succeed({ runId: "wfr_1", existing: false }),
        startPresetRun: (input) => {
          presetRuns.push(input);

          return Effect.succeed({ runId: "wfr_fill", existing: presetRuns.length > 1 });
        },
        cancelRun: () => Effect.succeed({ canceled: false, txid: null }),
        wake: () => Effect.void,
        provisionWorkspace: () => Effect.void,
        settle: async () => ({ ok: false, status: 404, message: "Run not found" }),
        runLive: async () => false,
      }),
      Layer.succeed(Kv, createMemoryKv()),
      Layer.succeed(Usage, makeUsage(emptyUsage)),
      FakeChats,
      Layer.succeed(Intel, makeIntel(createMemoryIntelStore(["ws_a:user_1"]).store)),
      Layer.succeed(CompTools, { forCaller: () => [], contextFor: async () => null }),
      FakeElectric,
      FakeConnections,
      Layer.succeed(
        Skills,
        makeSkills({
          store: createMemorySkillStore([]).store,
          kv: createMemoryKv(),
          now: () => new Date(),
        }),
      ),
      Layer.succeed(Images, createImageCache({ storage: createMemoryStorage() })),
      Layer.succeed(ChatFiles, createChatFiles({ storage: createMemoryStorage() })),
      // Money and saved views are covered in money.test.ts and saved-views.test.ts.
      Layer.succeed(
        Money,
        makeMoney(createMemoryMoneyStore([]).store, { fetch: async () => Response.json({}) }),
      ),
      Layer.succeed(SavedViews, makeSavedViews(createMemorySavedViewStore([]).store)),
      Layer.succeed(
        Tracking,
        makeTracking(createMemoryTrackingStore({ members: [] }).store, createMemoryKv()),
      ),
      // Memory is covered in Memory.test.ts; here it is off.
      Layer.succeed(
        Memory,
        makeMemory({
          store: null,
          researcher: null,
          mirror: createMemoryMirror().mirror,
          copies: noCopies,
          kv: createMemoryKv(),
          directory: createMemoryDirectory({}),
          prefix: "test",
          now: () => new Date(),
          log: () => {},
          background: () => {},
        }),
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

type Body = Record<string, string | null>;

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
