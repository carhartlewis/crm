import type { CaptureFacts } from "@comp/core/evidence-capture";
import type { JsonValue } from "@comp/workflows/json";
import { createMemoryKv } from "@comp/core/kv";
import { createChatFiles, createMemoryStorage } from "@comp/core/storage";
import { createInMemoryStore } from "@comp/memory/testing";
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { Effect, Layer, Logger, Option } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { Auth, type McpPrincipal } from "../../domains/auth/auth.ts";
import {
  agentUpload,
  type UploadParts,
} from "../../domains/browser-evidence/captures/agent-upload.ts";
import { EvidenceCaptures } from "../../domains/browser-evidence/captures/evidence-captures.ts";
import type { CaptureInput } from "../../domains/browser-evidence/contracts.ts";
import { CaptureRefused } from "../../domains/browser-evidence/errors.ts";
import { ChatAgent } from "../../domains/chats/chat-agent.ts";
import { Chats } from "../../domains/chats/chats.ts";
import { ChatsJev } from "../../domains/chats/chats-jev.ts";
import { ChatsStore } from "../../domains/chats/chats-store.ts";
import { createMemoryChatStore } from "../../domains/chats/chats-store-memory.ts";
import { CompTools } from "../../domains/comp-tools/comp-tools.ts";
import { Memory } from "../../domains/memory/memory.ts";
import { MemoryBackend } from "../../domains/memory/memory-backend.ts";
import { backendStore } from "../../domains/memory/memory-backend-adapter.ts";
import { MemoryCopies, noCopies } from "../../domains/memory/memory-copies.ts";
import { MemoryDirectory } from "../../domains/memory/memory-directory.ts";
import { createMemoryDirectory } from "../../domains/memory/memory-directory-memory.ts";
import { MemoryMirror } from "../../domains/memory/memory-mirror.ts";
import { createMemoryMirror } from "../../domains/memory/memory-mirror-memory.ts";
import { Skills } from "../../domains/skills/skills.ts";
import { SkillsSh } from "../../domains/skills/skills-sh.ts";
import { skillsShAdapter } from "../../domains/skills/skills-sh-adapter.ts";
import { SkillsStore } from "../../domains/skills/skills-store.ts";
import { createMemorySkillStore } from "../../domains/skills/skills-store-memory.ts";
import { WorkflowEngine } from "../../domains/workflows/engine/workflow-engine.ts";
import { StepTool } from "../../domains/workflows/workflow-step-tool.ts";
import { ChatFiles } from "../../platform/images.ts";
import { Kv } from "../../platform/kv.ts";
import { AgentApiRoutes } from "./internal-routes.ts";

/**
 * The agents' internal API (`InternalAgentApi`) over HTTP: the bodies, statuses and headers the
 * agent, the step runner and the browser tool read. The real token check is in Auth
 * (connections.test.ts); here the principal is a header.
 */

const FakeAuth = Layer.succeed(
  Auth,
  Auth.of({
    setMailConnection: () => Effect.void,
    googleTokens: () => Effect.die(new Error("Unexpected mail access")),
    handler: () => Effect.succeed(new Response(null, { status: 404 })),
    session: () => Effect.succeed(Option.none()),
    authorizeMcp: (request) => {
      const principal = request.headers.get("x-test-principal");

      if (!principal)
        return Effect.succeed({
          passed: false,
          response: Response.json(
            { error: "invalid_token" },
            { status: 401, headers: { "www-authenticate": "Bearer" } },
          ),
        });

      const parsed: McpPrincipal = JSON.parse(principal);

      return Effect.succeed({ passed: true, principal: parsed });
    },
    desktopStart: () => Effect.succeed(new Response(null, { status: 404 })),
    desktopFinish: () => Effect.succeed(new Response(null, { status: 404 })),
  }),
);

const facts: CaptureFacts = {
  url: "https://admin.google.com/ac/users",
  title: "Users",
  capturedAt: "2026-12-04T09:59:58.000Z",
  fullPage: true,
  viewport: { width: 1280, height: 800, deviceScale: 2 },
  userAgent: "Chrome",
  textSha256: null,
};

/** What the capture store does in the current test. */
interface CaptureMode {
  readonly member: boolean;
  readonly refuse?: string;
  readonly crash?: boolean;
}

let captureMode: CaptureMode = { member: true };
let created: CaptureInput[] = [];
let logs: string[] = [];

beforeEach(() => {
  captureMode = { member: true };
  created = [];
  logs = [];
});

const unused = Effect.die("not used by the agent's routes");

/** The capture store's two calls; the real upload rule runs over them. */
const capturesParts: UploadParts = {
  isMember: () => Effect.sync(() => captureMode.member),
  create: (input) =>
    Effect.suspend(() => {
      if (captureMode.refuse)
        return Effect.fail(new CaptureRefused({ message: captureMode.refuse }));

      if (captureMode.crash) return Effect.die(new Error("storage down"));

      created.push(input);

      return Effect.succeed({
        id: "cap_1",
        sha256: "a".repeat(64),
        stampedSha256: "b".repeat(64),
        capturedAt: input.facts.capturedAt,
        receivedAt: "2026-12-04T10:00:00.000Z",
        timestamped: true,
      });
    }),
};

const FakeCaptures = Layer.succeed(EvidenceCaptures, {
  ...capturesParts,
  upload: agentUpload(capturesParts),
  get: () => unused,
  file: () => unused,
  verify: () => unused,
  exportZip: () => unused,
});

const settled: unknown[] = [];

/** The chats the agent's routes see: Alice in `ws1`, and the token's `user_1` in `ws_1`. */
const chatStore = createMemoryChatStore(["ws1:alice", "ws_1:user_1"]);

/** A chat started by `userId`, with the eve session `sessionId`. */
const addChat = (id: string, sessionId: string, workspaceId = "ws1", userId = "alice") =>
  Effect.runPromise(
    chatStore.store.transact((tx) =>
      tx.insertChat({
        id,
        workspaceId,
        createdById: userId,
        title: "Hi",
        sessionId,
        permissionMode: "manual",
      }),
    ),
  );

const kindOf = (id: string) => chatStore.rows().chats.get(id)?.kind ?? "chat";

const FakeEngine = Layer.succeed(WorkflowEngine, {
  available: true,
  startRun: () => unused,
  startPresetRun: () => unused,
  cancelRun: () => unused,
  wake: () => Effect.void,
  settle: (workspaceId, input) =>
    Effect.sync(() => {
      settled.push({ workspaceId, ...input });

      return input.runId === "wfr_gone"
        ? { ok: false as const, status: 404 as const, message: "Run not found" }
        : { ok: true as const, settled: true };
    }),
  runLive: () => Effect.succeed(true),
});

const FakeStepTool = Layer.succeed(StepTool, {
  handle: (caller, body) =>
    Effect.succeed({ ok: true as const, output: { tool: body.tool, user: caller.userId } }),
});

const FakeCompTools = Layer.succeed(CompTools, {
  forCaller: () => [],
  toolsFor: () => [],
  contextFor: (caller) =>
    Effect.succeed(
      caller.userId === "alice"
        ? {
            workspace: { name: "Roadrunner Inc", website: "https://acme.test" },
            member: { name: "Alice", email: "alice@acme.test", role: "owner" },
          }
        : null,
    ),
});

const MemoryLive = Memory.layer.pipe(
  Layer.provide([
    Layer.succeed(MemoryBackend, {
      prefix: "test",
      store: backendStore(createInMemoryStore()),
      research: null,
    }),
    Layer.succeed(
      MemoryDirectory,
      createMemoryDirectory({
        members: ["ws1:alice"],
        workspaces: [{ id: "ws1", name: "Roadrunner Inc", website: "https://acme.test" }],
        companies: [
          { id: "com_acme00000000000000000000", workspaceId: "ws1", name: "Acme", domain: null },
        ],
      }),
    ),
    Layer.succeed(MemoryMirror, createMemoryMirror().mirror),
    Layer.succeed(MemoryCopies, noCopies),
    Layer.succeed(Kv, createMemoryKv()),
  ]),
);

const app = HttpRouter.toWebHandler(
  AgentApiRoutes.pipe(
    Layer.provide([
      FakeAuth,
      FakeCaptures,
      FakeEngine,
      FakeStepTool,
      FakeCompTools,
      MemoryLive,
      Skills.layer.pipe(
        Layer.provide([
          Layer.succeed(SkillsStore, createMemorySkillStore([]).store),
          Layer.succeed(SkillsSh, skillsShAdapter(createMemoryKv())),
        ]),
      ),
      Chats.layer.pipe(
        Layer.provide([
          Layer.succeed(ChatsStore, chatStore.store),
          Layer.succeed(ChatAgent, null),
          Layer.succeed(ChatsJev, null),
          Layer.succeed(Kv, createMemoryKv()),
          Layer.succeed(ChatFiles, createChatFiles({ storage: createMemoryStorage() })),
        ]),
      ),
      Logger.layer([
        Logger.make(({ message }) =>
          logs.push(String(Array.isArray(message) ? message[0] : message)),
        ),
      ]),
      HttpServer.layerServices,
    ]),
  ),
  { disableLogger: true },
);

afterAll(() => app.dispose());

const alice: McpPrincipal = { userId: "alice", workspaceId: "ws1", agentOrigin: "chat" };

/** A request with `text` as its body, as the agent's token's `principal` (none: no token). */
const callText = (method: string, path: string, principal: McpPrincipal | null, text?: string) => {
  const headers = new Headers({ "content-type": "application/json" });

  if (principal) headers.set("x-test-principal", JSON.stringify(principal));

  return app.handler(new Request(`http://api.test${path}`, { method, headers, body: text }));
};

/** A request with `body` as JSON. */
const call = (method: string, path: string, principal: McpPrincipal | null, body?: JsonValue) =>
  callText(method, path, principal, body === undefined ? undefined : JSON.stringify(body));

/** A capture upload with the browser tool's token. */
const upload = (body: JsonValue) =>
  call("POST", "/api/agent/evidence/captures", { userId: "user_1", workspaceId: "ws_1" }, body);

describe("agent memory", () => {
  test("the token guard answers a missing token itself, unchanged", async () => {
    const response = await call("POST", "/api/agent/memory/recall", null, { query: "anvils" });

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
    expect(await response.json()).toEqual({ error: "invalid_token" });
  });

  test("a body that doesn't match is `Invalid request`, and nothing is cached", async () => {
    const notJson = await callText("POST", "/api/agent/memory/remember", alice, "not json");
    const wrong = await call("POST", "/api/agent/memory/remember", alice, { text: 1 });

    for (const response of [notJson, wrong]) {
      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toBeNull();
    }

    expect(await notJson.json()).toEqual({ message: "Invalid request" });
    expect(await wrong.json()).toEqual({ message: "Invalid request" });
  });

  test("remember answers 204, recall and companies answer their value, all no-store", async () => {
    const remembered = await call("POST", "/api/agent/memory/remember", alice, {
      kind: "agent_fact",
      text: "We sell anvils.",
    });

    expect(remembered.status).toBe(204);
    expect(remembered.headers.get("cache-control")).toBe("no-store");
    expect(await remembered.text()).toBe("");

    const companies = await call("GET", "/api/agent/memory/companies", alice);

    expect(companies.status).toBe(200);
    expect(companies.headers.get("cache-control")).toBe("no-store");
    expect(await companies.json()).toEqual([
      expect.objectContaining({ id: "com_acme00000000000000000000", name: "Acme" }),
    ]);

    const recalled = await call("POST", "/api/agent/memory/recall", alice, { query: "anvils" });

    expect(recalled.status).toBe(200);
    expect(recalled.headers.get("cache-control")).toBe("no-store");
  });

  test("memory's refusal keeps its status and `{ message }` body", async () => {
    const stranger = { ...alice, userId: "mallory" };
    const response = await call("POST", "/api/agent/memory/recall", stranger, { query: "x" });

    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBeNull();
    expect(await response.json()).toEqual({ message: "Not a member of this workspace." });
  });
});

describe("agent context", () => {
  test("skills and context are the member's, never cached; a stranger has no context", async () => {
    const skills = await call("GET", "/api/agent/skills", alice);

    expect(skills.status).toBe(200);
    expect(skills.headers.get("cache-control")).toBe("no-store");
    expect(await skills.json()).toEqual([]);

    const context = await call("GET", "/api/agent/context", alice);

    expect(context.headers.get("cache-control")).toBe("no-store");
    expect(await context.json()).toEqual({
      workspace: { name: "Roadrunner Inc", website: "https://acme.test" },
      member: { name: "Alice", email: "alice@acme.test", role: "owner" },
    });

    const stranger = await call("GET", "/api/agent/context", { ...alice, userId: "mallory" });

    expect(stranger.status).toBe(403);
    expect(stranger.headers.get("cache-control")).toBeNull();
    expect(await stranger.json()).toEqual({ message: "Not a member of this workspace" });
  });

  test("a chat title answers the chat proxy's errors, private per cookie", async () => {
    const missing = await call("POST", "/api/agent/chats/title", alice, {
      sessionId: "ses_none",
      title: "Company list",
    });

    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toBe("no-store");
    expect(missing.headers.get("vary")).toBe("Cookie");
    expect(await missing.json()).toEqual({ _tag: "NotFound", message: expect.any(String) });

    const blank = await call("POST", "/api/agent/chats/title", alice, {
      sessionId: "ses_none",
      title: "  ",
    });

    expect(blank.status).toBe(400);
    expect(blank.headers.get("vary")).toBe("Cookie");
    expect(await blank.json()).toMatchObject({ _tag: "Invalid" });

    const bad = await call("POST", "/api/agent/chats/title", alice, { sessionId: "ses_none" });

    expect(bad.status).toBe(400);
    expect(bad.headers.get("vary")).toBeNull();
    expect(await bad.json()).toEqual({ message: "Invalid request" });
  });
});

describe("chat activity", () => {
  test("the turn's tools raise the chat's kind; nothing lowers it", async () => {
    await addChat("cht_activity", "ses_activity");

    const research = await call("POST", "/api/agent/chats/activity", alice, {
      sessionId: "ses_activity",
      tools: ["web_search", "bash"],
    });

    expect(research.status).toBe(204);
    expect(research.headers.get("cache-control")).toBe("no-store");
    expect(kindOf("cht_activity")).toBe("research");

    await call("POST", "/api/agent/chats/activity", alice, {
      sessionId: "ses_activity",
      tools: ["browser"],
    });
    await call("POST", "/api/agent/chats/activity", alice, {
      sessionId: "ses_activity",
      tools: ["web_search"],
    });

    expect(kindOf("cht_activity")).toBe("browser");
  });

  test("answers Not found for a chat the caller doesn't see, as the title does", async () => {
    await addChat("cht_bobs", "ses_bobs", "ws1", "bob");

    const stranger = await call("POST", "/api/agent/chats/activity", alice, {
      sessionId: "ses_bobs",
      tools: ["browser"],
    });

    expect(stranger.status).toBe(404);
    expect(stranger.headers.get("vary")).toBe("Cookie");
    expect(await stranger.json()).toEqual({ _tag: "NotFound", message: expect.any(String) });
    expect(kindOf("cht_bobs")).toBe("chat");
  });

  test("refuses a body that is too long or of the wrong shape", async () => {
    const bodies = [
      { sessionId: "ses_activity", tools: Array.from({ length: 201 }, () => "web_search") },
      { sessionId: "ses_activity", tools: ["x".repeat(201)] },
      { sessionId: "ses_activity", tools: "browser" },
    ];

    const responses = await Promise.all(
      bodies.map((body) => call("POST", "/api/agent/chats/activity", alice, body)),
    );

    expect(responses.map((response) => response.status)).toEqual([400, 400, 400]);
    expect(await Promise.all(responses.map((response) => response.json()))).toEqual(
      bodies.map(() => ({ message: "Invalid request" })),
    );
  });
});

describe("workflow settle and step tool", () => {
  const session: McpPrincipal = { ...alice, agentOrigin: "workflow" };
  const settle = { runId: "wfr_1", nodeKey: "research", sessionId: "ses_1", outcome: "done" };

  test("only a workflow session settles, before its body is read", async () => {
    const chat = await callText("POST", "/api/agent/workflows/settle", alice, "not json");

    expect(chat.status).toBe(403);
    expect(await chat.json()).toEqual({ message: "Only a workflow session settles a step" });

    const bad = await call("POST", "/api/agent/workflows/settle", session, { runId: "wfr_1" });

    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ message: "Invalid request" });
  });

  test("a settled step is 204; the engine's refusal keeps its status, never cached", async () => {
    const done = await call("POST", "/api/agent/workflows/settle", session, settle);

    expect(done.status).toBe(204);
    expect(done.headers.get("cache-control")).toBe("no-store");
    expect(settled.at(-1)).toEqual({ workspaceId: "ws1", ...settle, itemIndex: null });

    const gone = await call("POST", "/api/agent/workflows/settle", session, {
      ...settle,
      runId: "wfr_gone",
    });

    expect(gone.status).toBe(404);
    expect(gone.headers.get("cache-control")).toBe("no-store");
    expect(await gone.json()).toEqual({ message: "Run not found" });
  });

  test("the step tool needs a step token, then answers the step tool's result", async () => {
    const noStep = await call("POST", "/api/agent/workflows/step-tool", session, {});

    expect(noStep.status).toBe(403);
    expect(await noStep.json()).toEqual({
      ok: false,
      error: "A step token is required",
      code: "unauthorized",
    });

    const step: McpPrincipal = {
      ...session,
      step: { runId: "wfr_1", nodeKey: "load", itemIndex: null, grants: [], preview: false },
    };

    const bad = await callText("POST", "/api/agent/workflows/step-tool", step, "not json");

    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ ok: false, error: "Invalid request", code: "bad_request" });

    const answered = await call("POST", "/api/agent/workflows/step-tool", step, {
      tool: "comp__get_company",
      input: { id: "com_1" },
      seq: 1,
    });

    expect(answered.status).toBe(200);
    expect(answered.headers.get("cache-control")).toBe("no-store");
    expect(await answered.json()).toEqual({
      ok: true,
      output: { tool: "comp__get_company", user: "alice" },
    });
  });
});

describe("POST /api/agent/evidence/captures", () => {
  test("stores the bytes for the token's member and workspace, as a chat capture", async () => {
    const response = await upload({
      evidence_id: "evd_1",
      origin_id: "cht_1",
      png: Uint8Array.from([1, 2, 3]).toBase64(),
      facts,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: "cap_1",
      sha256: "a".repeat(64),
      captured_at: "2026-12-04T09:59:58.000Z",
      received_at: "2026-12-04T10:00:00.000Z",
      timestamped: true,
    });
    expect(created).toEqual([
      {
        workspaceId: "ws_1",
        evidenceId: "evd_1",
        actor: { kind: "chat", userId: "user_1", originId: "cht_1" },
        png: Uint8Array.from([1, 2, 3]),
        facts,
      },
    ]);
  });

  test("a capture made in a chat makes it an evidence chat; a stranger's id changes nothing", async () => {
    await addChat("cht_capture", "ses_capture", "ws_1", "user_1");
    await addChat("cht_other", "ses_other", "ws1", "alice");

    const body = { png: Uint8Array.from([1, 2, 3]).toBase64(), facts };

    expect((await upload({ ...body, origin_id: "ses_capture" })).status).toBe(200);
    expect((await upload({ ...body, origin_id: "ses_other" })).status).toBe(200);

    expect(kindOf("cht_capture")).toBe("evidence");
    expect(kindOf("cht_other")).toBe("chat");
  });

  test("refuses a body without facts or with bad facts", async () => {
    const missing = await upload({ png: "AAAA" });

    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ message: "Send png (base64) and facts." });
    expect(
      (await upload({ png: "AAAA", facts: { ...facts, capturedAt: "yesterday" } })).status,
    ).toBe(400);
  });

  test("refuses a caller who is no longer a member", async () => {
    captureMode = { member: false };

    expect((await upload({ png: "AAAA", facts })).status).toBe(403);
    expect(created).toEqual([]);
  });

  test("says why the store refused, and hides a crash", async () => {
    captureMode = { member: true, refuse: "A capture is a PNG image." };

    const refused = await upload({ png: "AAAA", facts });

    expect(refused.status).toBe(422);
    expect(await refused.json()).toEqual({ message: "A capture is a PNG image." });

    captureMode = { member: true, crash: true };

    const crashed = await upload({ png: "AAAA", facts });

    expect(crashed.status).toBe(500);
    expect(await crashed.json()).toEqual({
      message: "The capture could not be stored. Try again.",
    });
    expect(logs).toEqual(["evidence captures: an upload failed"]);
  });
});
