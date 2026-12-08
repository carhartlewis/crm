import { describe, expect, test } from "bun:test";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { type BatchKv, createMemoryKv } from "@comp/core/kv";
import { createChatFiles, createMemoryStorage } from "@comp/core/storage";
import type { JevClient } from "@comp/memory/jev";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  ManagedRuntime,
  Option,
  References,
} from "effect";
import { TestClock } from "effect/testing";
import { ChatFiles } from "../../platform/images.ts";
import { Kv } from "../../platform/kv.ts";
import { ChatAgent, type ChatAgentService } from "./chat-agent.ts";
import { ChatsJev } from "./chats-jev.ts";
import { jevCalls } from "./chats-jev-adapter.ts";
import { ChatsStore, type ChatsStoreService } from "./chats-store.ts";
import { createMemoryChatStore } from "./chats-store-memory.ts";
import {
  type ChatActor,
  Chats,
  HISTORY_READ_WAIT_MS,
  proxiedSession,
  relayTicketSocketPath,
} from "./chats.ts";
import { ChatAgentError } from "./errors.ts";

const person = (id: string, workspace = "ws_a"): ChatActor => ({
  id,
  name: id,
  email: `${id}@example.com`,
  activeWorkspaceId: workspace,
});

const alice = person("alice");
const bob = person("bob");
const mallory = person("mallory", "ws_b");

/** A WebSocket that never connects. */
class FakeSocket extends EventTarget {
  readonly readyState = 0;
  send() {}
  close() {}
}

/** Stand-ins for eve stream events. */
interface FakeEvent {
  readonly type: string;
  readonly data?: object;
  readonly meta?: object;
}

/** A failed agent call. */
const down = (cause: string) => new ChatAgentError({ operation: "fake", cause });

/** A fake eve: numbered sessions, a growing event log per session, and recorded calls. */
function fakeAgent() {
  let next = 0;
  const logs = new Map<string, FakeEvent[]>();
  const calls: string[] = [];
  const modes: string[] = [];
  const records: string[] = [];

  const agent: ChatAgentService = {
    createSession: (caller) =>
      Effect.sync(() => {
        next += 1;
        calls.push(`create ${caller.id}`);
        logs.set(`ses_${next}`, []);

        return `ses_${next}`;
      }),
    readEvents: (_caller, sessionId, startIndex) =>
      Effect.suspend(() => {
        calls.push(`read ${sessionId} from ${startIndex}`);
        const log = logs.get(sessionId);

        // As eve after a restart: a session it no longer knows can't be read.
        if (!log) return Effect.fail(down("session not found"));

        return Effect.succeed({ events: log.slice(startIndex), streamIndex: log.length });
      }),
    endSession: (sessionId) =>
      Effect.sync(() => {
        calls.push(`end ${sessionId}`);
      }),
    forward: (caller, path, request) =>
      Effect.sync(() => {
        calls.push(`${request.method} ${path} as ${caller.id} in ${caller.workspaceId}`);
        modes.push(caller.permissionMode ?? "none");
        records.push(caller.record ? `${caller.record.kind} ${caller.record.id}` : "none");

        return new Response("{}", { status: 202 });
      }),
    socket: (caller, path) =>
      Effect.sync(() => {
        calls.push(`socket ${path} as ${caller.id} in ${caller.workspaceId}`);

        return new FakeSocket();
      }),
  };

  return {
    agent,
    calls,
    modes,
    records,
    append: (sessionId: string, event: FakeEvent) => logs.get(sessionId)?.push(event),
    /** Eve restarted: every session it had is gone. */
    restart: () => logs.clear(),
  };
}

/** What the chats service runs on: a store, the agent, a Kv and Jev. */
interface Parts {
  readonly store: ChatsStoreService;
  readonly agent: ChatAgentService | null;
  readonly kv?: BatchKv;
  readonly jev?: JevClient;
}

const chatsLayer = ({ store, agent, kv = createMemoryKv(), jev }: Parts) =>
  Chats.layer.pipe(
    Layer.provide([
      Layer.succeed(ChatsStore, store),
      Layer.succeed(ChatAgent, agent),
      Layer.succeed(ChatsJev, jev ? jevCalls(jev) : null),
      Layer.succeed(Kv, kv),
      Layer.succeed(ChatFiles, createChatFiles({ storage: createMemoryStorage() })),
    ]),
  );

/** The service from its layer. */
const build = (parts: Parts) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* Chats;
    }).pipe(Effect.provide(chatsLayer(parts))),
  );

async function setup() {
  const memory = createMemoryChatStore(["ws_a:alice:owner", "ws_a:bob", "ws_b:mallory"]);

  const eve = fakeAgent();
  const kv = createMemoryKv();

  return {
    ...memory,
    ...eve,
    kv,
    chats: await build({ store: memory.store, agent: eve.agent, kv }),
  };
}

/** The failure's tag, "Die" for a defect, or "Success". */
async function outcome<A, E extends object>(effect: Effect.Effect<A, E>) {
  const exit = await Effect.runPromiseExit(
    Effect.provideService(effect, References.MinimumLogLevel, "None"),
  );

  if (Exit.isSuccess(exit)) return "Success";

  return Option.match(Cause.findErrorOption(exit.cause), {
    onNone: () => "Die",
    onSome: (error) => error.constructor.name,
  });
}

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

const chatId = () => createId(ID_PREFIXES.chat);

const get = () => new Request("http://api.test/x");

describe("starting a chat", () => {
  test("takes the prewarmed session, so the first message skips session start", async () => {
    const { chats, calls } = await setup();

    await run(chats.prewarm(alice));
    // A second prewarm keeps the session it has.
    await run(chats.prewarm(alice));

    const created = await run(chats.create(alice, { id: chatId(), title: "Hi" }));

    expect(created.sessionId).toBe("ses_1");
    // One session made, then a quick read to prove it still exists.
    expect(calls).toEqual(["create alice", "read ses_1 from 0"]);
  });

  test("a prewarmed session lost in an agent restart is replaced, not handed out", async () => {
    const memory = createMemoryChatStore(["ws_a:alice"]);
    const eve = fakeAgent();
    const chats = await build({ store: memory.store, agent: eve.agent, kv: createMemoryKv() });

    await run(chats.prewarm(alice));
    eve.restart();

    const created = await run(chats.create(alice, { id: chatId(), title: "Hi" }));

    expect(created.sessionId).toBe("ses_2");
  });

  test("creates a session when none is prewarmed, and a prewarmed one is used once", async () => {
    const { chats } = await setup();

    await run(chats.prewarm(alice));
    await run(chats.create(alice, { id: chatId(), title: "One" }));
    const second = await run(chats.create(alice, { id: chatId(), title: "Two" }));

    expect(second.sessionId).toBe("ses_2");
  });

  test("a prewarmed session is per person", async () => {
    const { chats } = await setup();

    await run(chats.prewarm(alice));
    const bobs = await run(chats.create(bob, { id: chatId(), title: "Mine" }));

    expect(bobs.sessionId).toBe("ses_2");
  });

  test("refuses bad ids, empty titles and non-members", async () => {
    const { chats } = await setup();

    expect(await outcome(chats.create(alice, { id: "x", title: "Hi" }))).toBe("Invalid");
    expect(await outcome(chats.create(alice, { id: chatId(), title: " " }))).toBe("Invalid");
    expect(await outcome(chats.create(person("eve"), { id: chatId(), title: "Hi" }))).toBe(
      "NoActiveWorkspace",
    );
  });

  test("without an agent, chats can't start", async () => {
    const memory = createMemoryChatStore(["ws_a:alice"]);
    const chats = await build({ store: memory.store, agent: null, kv: createMemoryKv() });

    expect(await outcome(chats.create(alice, { id: chatId(), title: "Hi" }))).toBe(
      "AgentUnavailable",
    );
  });
});

async function alicesChat() {
  const context = await setup();
  const id = chatId();

  await run(context.chats.create(alice, { id, title: "Pipeline" }));

  return { ...context, id };
}

describe("who sees and changes a chat", () => {
  test("a chat is only its starter's (ADR 0048)", async () => {
    const { chats, id } = await alicesChat();

    expect(await outcome(chats.history(alice, id))).toBe("Success");
    // A teammate in the same workspace gets Not found, as for an id that doesn't exist.
    expect(await outcome(chats.history(bob, id))).toBe("NotFound");
    expect(await outcome(chats.visible(bob, id))).toBe("NotFound");
    // Another workspace's chat is not found: ids reveal nothing.
    expect(await outcome(chats.history(mallory, id))).toBe("NotFound");
  });

  test("only someone who can see a chat attaches files to it", async () => {
    const { chats, id } = await alicesChat();
    const text = new TextEncoder().encode("Pipeline notes").toBase64();

    expect(await run(chats.startFile(alice, id, { filename: "notes.txt", size: 14 }))).toEqual({
      kind: "api",
    });
    expect(
      await run(chats.storeFile(alice, id, { filename: "notes.txt", base64: text })),
    ).toMatchObject({ mediaType: expect.stringContaining("text/plain") });

    expect(await outcome(chats.startFile(bob, id, { filename: "notes.txt", size: 14 }))).toBe(
      "NotFound",
    );
    expect(await outcome(chats.storeFile(bob, id, { filename: "notes.txt", base64: text }))).toBe(
      "NotFound",
    );
    expect(
      await outcome(chats.confirmFile(mallory, id, { filename: "notes.txt", url: "https://x/y" })),
    ).toBe("NotFound");
  });

  test("a file chats don't take is Invalid", async () => {
    const { chats, id } = await alicesChat();

    expect(await outcome(chats.startFile(alice, id, { filename: "tool.exe", size: 10 }))).toBe(
      "Invalid",
    );
    expect(
      await outcome(chats.confirmFile(alice, id, { filename: "notes.txt", url: "https://x/y" })),
    ).toBe("Invalid");
  });

  test("only the starter renames or deletes a chat", async () => {
    const { chats, calls, rows, id } = await alicesChat();

    expect(await outcome(chats.update(bob, id, { title: "Mine now" }))).toBe("NotFound");
    expect(await outcome(chats.remove(bob, id))).toBe("NotFound");
    expect(await outcome(chats.update(alice, id, { title: "Q4 pipeline" }))).toBe("Success");
    expect(rows().chats.get(id)).toMatchObject({ title: "Q4 pipeline" });
    expect(await outcome(chats.remove(alice, id))).toBe("Success");
    expect(calls).toContain("end ses_1");
  });
});

/** Alice's chat, where Carol is a member of both workspaces with the other one active. */
async function sharedSetup() {
  const memory = createMemoryChatStore(
    ["ws_a:alice:owner", "ws_a:bob", "ws_b:mallory", "ws_a:carol", "ws_b:carol"],
    { alice: "Alice Adams" },
  );

  const eve = fakeAgent();
  const kv = createMemoryKv();
  const chats = await build({ store: memory.store, agent: eve.agent, kv });
  const id = chatId();

  await run(chats.create(alice, { id, title: "Pipeline" }));

  return { ...memory, ...eve, kv, chats, id };
}

const post = () => new Request("http://api.test/x", { method: "POST", body: "{}" });

/** Where an event sits in line 1 of a session's stream. */
const lineOne = (index: number) => ({
  position: { line: 1, index },
  at: "2026-12-07T09:00:00Z",
});

describe("a chat shared by link (ADR 0066)", () => {
  const carolInB = person("carol", "ws_b");

  test("a private chat is its starter's alone; shared, every member of its workspace reads it", async () => {
    const { chats, rows, id } = await sharedSetup();

    expect(await run(chats.summary(alice, id))).toEqual({
      id,
      title: "Pipeline",
      kind: "chat",
      recordKind: null,
      recordId: null,
      createdById: "alice",
      starterName: "Alice Adams",
      sharedAt: null,
      readOnly: false,
    });
    expect(await outcome(chats.summary(bob, id))).toBe("NotFound");
    expect(await outcome(chats.history(bob, id))).toBe("NotFound");

    expect(await run(chats.share(alice, id, true))).toEqual({ txid: expect.any(Number) });
    expect(rows().chats.get(id)?.sharedAt).toBeInstanceOf(Date);

    const read = await run(chats.summary(bob, id));

    expect(read).toMatchObject({
      id,
      title: "Pipeline",
      starterName: "Alice Adams",
      readOnly: true,
    });
    expect(read.sharedAt).toBe(rows().chats.get(id)?.sharedAt?.toISOString() ?? "missing");
    expect(await outcome(chats.history(bob, id))).toBe("Success");
    expect((await run(chats.summary(alice, id))).readOnly).toBe(false);

    // Another workspace's member, and a member whose active workspace is another, get Not found.
    expect(await outcome(chats.summary(mallory, id))).toBe("NotFound");
    expect(await outcome(chats.history(mallory, id))).toBe("NotFound");
    expect(await outcome(chats.summary(carolInB, id))).toBe("NotFound");
    expect(await outcome(chats.history(carolInB, id))).toBe("NotFound");
    // Someone in no workspace learns nothing either.
    expect(await outcome(chats.history(person("erin"), id))).toBe("NoActiveWorkspace");
  });

  test("only the starter shares or unshares; unsharing ends reading", async () => {
    const { chats, rows, id } = await sharedSetup();

    expect(await outcome(chats.share(bob, id, true))).toBe("NotFound");
    expect(rows().chats.get(id)?.sharedAt ?? null).toBeNull();

    await run(chats.share(alice, id, true));

    expect(await outcome(chats.share(bob, id, false))).toBe("NotFound");
    expect(await outcome(chats.share(mallory, id, false))).toBe("NotFound");
    expect(rows().chats.get(id)?.sharedAt).toBeInstanceOf(Date);

    await run(chats.share(alice, id, false));

    expect(rows().chats.get(id)?.sharedAt).toBeNull();
    expect(await outcome(chats.history(bob, id))).toBe("NotFound");
    expect(await outcome(chats.summary(bob, id))).toBe("NotFound");
    expect(await run(chats.summary(alice, id))).toMatchObject({ sharedAt: null, readOnly: false });
  });

  test("a shared chat stops opening for readers when its starter leaves the workspace", async () => {
    const { chats, removeMember, id } = await sharedSetup();

    await run(chats.share(alice, id, true));

    expect(await outcome(chats.history(bob, id))).toBe("Success");

    removeMember("ws_a", "alice");

    expect(await outcome(chats.history(bob, id))).toBe("NotFound");
    expect(await outcome(chats.summary(bob, id))).toBe("NotFound");
    expect(await outcome(chats.history(carolInB, id))).toBe("NotFound");
  });

  test("sharing takes the time from the clock", async () => {
    const { chats, rows, id } = await sharedSetup();
    const clock = ManagedRuntime.make(TestClock.layer());

    await clock.runPromise(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.UTC(2026, 11, 7, 9, 30));
        yield* chats.share(alice, id, true);
      }),
    );
    await clock.dispose();

    expect(rows().chats.get(id)?.sharedAt?.toISOString()).toBe("2026-12-07T09:30:00.000Z");
  });

  test("a reader only reads: sending, controls, the browser, files and changes stay the starter's", async () => {
    const { chats, calls, id } = await sharedSetup();
    const text = new TextEncoder().encode("notes").toBase64();

    await run(chats.share(alice, id, true));
    calls.length = 0;

    const sends = [
      "/eve/v1/session/ses_1",
      "/eve/v1/session/ses_1/cancel",
      "/eve/v1/session/ses_1/compact",
      "/eve/v1/session/ses_1/clear",
    ].map((path) => outcome(chats.forward(bob, id, path, post())));

    const reads = [
      "/eve/v1/session/ses_1/stream",
      "/eve/v1/browser/ses_1/stream",
      "/eve/v1/browser/ses_1/action",
      "/eve/v1/browser/ses_1/relay/up",
      "/eve/v1/browser/ses_1/relay/down",
    ].map((path) => outcome(chats.forward(bob, id, path, get())));

    // The agent proxy stays the starter's: a reader's live stream too (they re-read the history).
    expect(await Promise.all([...sends, ...reads])).toEqual(Array(9).fill("NotFound"));

    expect(await outcome(chats.relayTicket(bob, id, "/eve/v1/browser/ses_1/relay/ws"))).toBe(
      "NotFound",
    );
    expect(await outcome(chats.relayTicket(bob, id, "/eve/v1/browser/ses_1/view/ws"))).toBe(
      "NotFound",
    );
    expect(await outcome(chats.visible(bob, id))).toBe("NotFound");
    expect(await outcome(chats.startFile(bob, id, { filename: "notes.txt", size: 5 }))).toBe(
      "NotFound",
    );
    expect(await outcome(chats.storeFile(bob, id, { filename: "notes.txt", base64: text }))).toBe(
      "NotFound",
    );
    expect(
      await outcome(chats.confirmFile(bob, id, { filename: "notes.txt", url: "https://x/y" })),
    ).toBe("NotFound");
    expect(
      await outcome(chats.followUp(bob, id, { message: "Stop", task: "Research customers" })),
    ).toBe("NotFound");
    expect(await outcome(chats.recommend(bob, id, "Summarise"))).toBe("NotFound");
    expect(await outcome(chats.update(bob, id, { title: "Mine now" }))).toBe("NotFound");
    expect(await outcome(chats.update(bob, id, { permissionMode: "bypass" }))).toBe("NotFound");
    expect(await outcome(chats.remove(bob, id))).toBe("NotFound");
    expect(
      await outcome(chats.titleFromAgent({ userId: "bob", workspaceId: "ws_a" }, "ses_1", "X")),
    ).toBe("NotFound");
    expect(
      await outcome(
        chats.kindFromAgent({ userId: "bob", workspaceId: "ws_a" }, "ses_1", ["browser"]),
      ),
    ).toBe("NotFound");

    // Nothing reached the agent for Bob.
    expect(calls).toEqual([]);
  });

  test("a reader's history has the conversation and artifacts, not other tools' data", async () => {
    const { chats, append, kv, id } = await sharedSetup();
    const owner = { runId: "run_1" };
    const artifact = { path: "report.html", title: "Report", data: "PGgxPkhpPC9oMT4=" };

    const events = [
      {
        type: "delivery.consumed",
        data: {
          deliveryId: "d1",
          turnId: "t1",
          parts: [{ kind: "text", text: "Write the report" }],
        },
        meta: lineOne(0),
      },
      {
        type: "call.requested",
        data: {
          callId: "c1",
          owner,
          capability: { kind: "tool", name: "read_inbox" },
          input: { query: "salary" },
        },
        meta: lineOne(1),
      },
      {
        type: "call.settled",
        data: { callId: "c1", outcome: "completed", output: { mail: "private" } },
        meta: lineOne(2),
      },
      {
        type: "call.requested",
        data: {
          callId: "c2",
          owner,
          capability: { kind: "tool", name: "publish_artifact" },
          input: { path: "report.html", title: "Report" },
        },
        meta: lineOne(3),
      },
      {
        type: "call.settled",
        data: { callId: "c2", outcome: "completed", output: artifact },
        meta: lineOne(4),
      },
      {
        type: "interaction.opened",
        data: {
          interactionId: "i1",
          subject: { callId: "c3" },
          request: { kind: "approval", prompt: "Send the email?" },
        },
        meta: { ...lineOne(5), endOfLine: true },
      },
    ];

    for (const event of events) append("ses_1", event);

    await run(chats.share(alice, id, true));

    const bobs = await run(chats.history(bob, id));

    // The starter's session id stays on the server.
    expect(bobs.session).toEqual({ sessionId: "", streamIndex: events.length });
    expect(JSON.stringify(bobs)).not.toContain("ses_1");
    expect(bobs.events).toEqual([
      events[0],
      {
        ...events[1],
        data: {
          callId: "c1",
          owner,
          capability: { kind: "tool", name: "read_inbox" },
          input: null,
        },
      },
      { ...events[2], data: { callId: "c1", outcome: "completed", output: null } },
      events[3],
      // The prompt is left out, and the line now ends on the artifact's call.
      { ...events[4], meta: { ...lineOne(4), endOfLine: true } },
    ]);

    // The starter's history, and the cache readers share, keep every event as it was.
    expect((await run(chats.history(alice, id))).events).toEqual(events);
    expect(JSON.parse((await kv.get(`chat:history:${id}`)) ?? "{}").events).toEqual(events);
  });
});

describe("history", () => {
  test("serves saved events from the cache and reads only the new lines from eve", async () => {
    const { chats, calls, append } = await setup();
    const id = chatId();

    await run(chats.create(alice, { id, title: "Hi" }));
    append("ses_1", { type: "turn.started" });

    const first = await run(chats.history(alice, id));

    append("ses_1", { type: "turn.settled" });

    const second = await run(chats.history(alice, id));

    expect(first).toEqual({
      session: { sessionId: "ses_1", streamIndex: 1 },
      events: [{ type: "turn.started" }],
    });
    expect(second.events).toEqual([{ type: "turn.started" }, { type: "turn.settled" }]);
    expect(calls.filter((call) => call.startsWith("read"))).toEqual([
      "read ses_1 from 0",
      "read ses_1 from 1",
    ]);
  });

  test("when eve is down, the cached events still load", async () => {
    const memory = createMemoryChatStore(["ws_a:alice"]);
    const eve = fakeAgent();
    const kv = createMemoryKv();
    const chats = await build({ store: memory.store, agent: eve.agent, kv });
    const id = chatId();

    await run(chats.create(alice, { id, title: "Hi" }));
    eve.append("ses_1", { type: "turn.started" });
    await run(chats.history(alice, id));

    const agentDown = await build({
      store: memory.store,
      agent: { ...eve.agent, readEvents: () => Effect.fail(down("down")) },
      kv,
    });

    expect((await run(agentDown.history(alice, id))).events).toEqual([{ type: "turn.started" }]);
  });

  test("a slow agent doesn't hold the page: the cached events load at the time limit", async () => {
    const memory = createMemoryChatStore(["ws_a:alice"]);
    const eve = fakeAgent();
    const kv = createMemoryKv();
    const chats = await build({ store: memory.store, agent: eve.agent, kv });
    const id = chatId();

    await run(chats.create(alice, { id, title: "Hi" }));
    eve.append("ses_1", { type: "turn.started" });
    await run(chats.history(alice, id));

    // The read never answers; the test clock moves past the wait once it has started.
    const reading = Deferred.makeUnsafe<void>();

    const slow = ManagedRuntime.make(
      Layer.mergeAll(
        chatsLayer({
          store: memory.store,
          agent: {
            ...eve.agent,
            readEvents: () => Effect.andThen(Deferred.succeed(reading, undefined), Effect.never),
          },
          kv,
        }),
        TestClock.layer(),
      ),
    );

    const history = await slow.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild((yield* Chats).history(alice, id));

        yield* Deferred.await(reading);
        yield* TestClock.adjust(HISTORY_READ_WAIT_MS);

        return yield* Fiber.join(fiber);
      }),
    );

    await slow.dispose();

    expect(history).toEqual({
      session: { sessionId: "ses_1", streamIndex: 1 },
      events: [{ type: "turn.started" }],
    });
  });
});

describe("a message sent while the agent works", () => {
  test("is judged for a chat the person can see, and steers without a judge", async () => {
    const memory = createMemoryChatStore(["ws_a:alice", "ws_a:bob"]);
    const eve = fakeAgent();
    const kv = createMemoryKv();

    const judged = await build({
      store: memory.store,
      agent: eve.agent,
      kv,
      jev: {
        decide: async () => ({
          model: "fake",
          answers: { handling: { type: "choice", choice: "queue", probability: 1 } },
        }),
      },
    });

    const unjudged = await build({ store: memory.store, agent: eve.agent, kv });
    const id = chatId();
    const input = { task: "Research our customers", message: "Then email Capgo" };

    await run(judged.create(alice, { id, title: "Hi" }));

    expect(await run(judged.followUp(alice, id, input))).toEqual({ mode: "queue" });
    expect(await run(unjudged.followUp(alice, id, input))).toEqual({ mode: "steer" });
    // Bob can't see Alice's private chat, so he learns nothing about it.
    expect(await outcome(judged.followUp(bob, id, input))).toBe("NotFound");
  });
});

describe("the agent proxy", () => {
  test("forwards only the chat's own session, as the caller", async () => {
    const { chats, calls, rows } = await setup();
    const id = chatId();

    await run(chats.create(alice, { id, title: "Hi" }));

    const before = rows().chats.get(id)?.lastMessageAt ?? 0;
    const message = new Request("http://api.test/x", { method: "POST", body: "{}" });

    expect(await outcome(chats.forward(alice, id, "/eve/v1/session/ses_1", message))).toBe(
      "Success",
    );
    expect(
      await outcome(
        chats.forward(alice, id, "/eve/v1/session/ses_1/stream", new Request("http://api.test/x")),
      ),
    ).toBe("Success");
    expect(calls.slice(-2)).toEqual([
      "POST /eve/v1/session/ses_1 as alice in ws_a",
      "GET /eve/v1/session/ses_1/stream as alice in ws_a",
    ]);
    expect(rows().chats.get(id)?.lastMessageAt).toBeGreaterThanOrEqual(before);
  });

  test("refuses another session, session creation, and chats the caller can't see", async () => {
    const { chats } = await setup();
    const id = chatId();

    await run(chats.create(alice, { id, title: "Hi" }));

    expect(await outcome(chats.forward(alice, id, "/eve/v1/session/ses_9/stream", get()))).toBe(
      "NotFound",
    );
    expect(await outcome(chats.forward(alice, id, "/eve/v1/session", get()))).toBe("NotFound");
    expect(await outcome(chats.forward(bob, id, "/eve/v1/session/ses_1/stream", get()))).toBe(
      "NotFound",
    );
  });

  test("browser access is limited to the starter and the chat session", async () => {
    const { chats } = await setup();
    const id = chatId();
    await run(chats.create(alice, { id, title: "Hi" }));
    expect(await outcome(chats.forward(alice, id, "/eve/v1/browser/ses_1/stream", get()))).toBe(
      "Success",
    );
    expect(await outcome(chats.forward(bob, id, "/eve/v1/browser/ses_1/stream", get()))).toBe(
      "NotFound",
    );
    expect(await outcome(chats.forward(alice, id, "/eve/v1/browser/ses_9/action", get()))).toBe(
      "NotFound",
    );
    expect(await outcome(chats.forward(alice, id, "/eve/v1/browser/ses_1/relay/up", get()))).toBe(
      "Success",
    );
    expect(await outcome(chats.forward(alice, id, "/eve/v1/browser/ses_1/relay/down", get()))).toBe(
      "Success",
    );
    // Alice's cached check never lets Bob in.
    expect(await outcome(chats.forward(bob, id, "/eve/v1/browser/ses_1/relay/up", get()))).toBe(
      "NotFound",
    );
    expect(proxiedSession("/eve/v1/browser/ses_1/relay")).toBeUndefined();
    expect(proxiedSession("/eve/v1/browser-relay/ses_1")).toBeUndefined();
    expect(proxiedSession("/eve/v1/browser-bridge/ses_1")).toBeUndefined();
    expect(proxiedSession("/eve/v1/browser/ses_1/cookies")).toBeUndefined();
  });

  test("a relay check is kept for 30 seconds; other paths check every time", async () => {
    let now = 0;
    const memory = createMemoryChatStore(["ws_a:alice:owner", "ws_a:bob"]);
    const reads: string[] = [];

    const store = {
      ...memory.store,
      role: (...args: Parameters<typeof memory.store.role>) => {
        reads.push("role");

        return memory.store.role(...args);
      },
      chat: (...args: Parameters<typeof memory.store.chat>) => {
        reads.push("chat");

        return memory.store.chat(...args);
      },
    };

    const chats = await build({
      store,
      agent: fakeAgent().agent,
      kv: createMemoryKv(() => now),
    });

    const id = chatId();
    await run(chats.create(alice, { id, title: "Hi" }));
    const relay = "/eve/v1/browser/ses_1/relay/down";

    reads.length = 0;
    await run(chats.forward(alice, id, relay, get()));
    await run(chats.forward(alice, id, relay, get()));
    expect(reads).toEqual(["role", "chat"]);

    now = 31_000;
    await run(chats.forward(alice, id, relay, get()));
    expect(reads).toEqual(["role", "chat", "role", "chat"]);

    // Another session id in the path is checked, and refused.
    expect(await outcome(chats.forward(alice, id, "/eve/v1/browser/ses_9/relay/up", get()))).toBe(
      "NotFound",
    );

    reads.length = 0;
    await run(chats.forward(alice, id, "/eve/v1/browser/ses_1/stream", get()));
    await run(chats.forward(alice, id, "/eve/v1/browser/ses_1/stream", get()));
    expect(reads).toEqual(["role", "chat", "role", "chat"]);
  });

  test("a refused relay check is not kept", async () => {
    const { chats, kv } = await setup();
    const id = chatId();
    await run(chats.create(alice, { id, title: "Hi" }));
    const outsider = person("erin");
    const relay = "/eve/v1/browser/ses_1/relay/up";

    expect(await outcome(chats.forward(outsider, id, relay, get()))).toBe("NoActiveWorkspace");
    expect(await kv.get(`chat:relay-access:erin:ws_a:${id}`)).toBeNull();
  });

  test("a relay ticket goes to the chat's starter, once, for its own session", async () => {
    let now = 0;
    const memory = createMemoryChatStore(["ws_a:alice:owner", "ws_a:bob"]);
    const eve = fakeAgent();

    const chats = await build({
      store: memory.store,
      agent: eve.agent,
      kv: createMemoryKv(() => now),
    });

    const id = chatId();
    await run(chats.create(alice, { id, title: "Hi" }));
    const path = "/eve/v1/browser/ses_1/relay/ws";

    expect(await outcome(chats.relayTicket(bob, id, path))).toBe("NotFound");
    expect(await outcome(chats.relayTicket(alice, id, "/eve/v1/browser/ses_9/relay/ws"))).toBe(
      "NotFound",
    );

    const { ticket } = await run(chats.relayTicket(alice, id, path));
    const caller = await run(chats.redeemRelayTicket(ticket, id, path));
    expect(Option.getOrNull(caller)).toMatchObject({ id: "alice", workspaceId: "ws_a" });
    // Single use.
    expect(Option.isNone(await run(chats.redeemRelayTicket(ticket, id, path)))).toBe(true);

    // Another chat's path, and a ticket past its 30 seconds, are refused.
    const other = await run(chats.relayTicket(alice, id, path));
    expect(Option.isNone(await run(chats.redeemRelayTicket(other.ticket, chatId(), path)))).toBe(
      true,
    );

    const late = await run(chats.relayTicket(alice, id, path));
    now = 31_000;
    expect(Option.isNone(await run(chats.redeemRelayTicket(late.ticket, id, path)))).toBe(true);

    await run(chats.relaySocket(Option.getOrThrow(caller), path));
    expect(eve.calls.at(-1)).toBe(`socket ${path} as alice in ws_a`);
  });

  test("session paths: the session itself and its stream, nothing else", () => {
    expect(proxiedSession("/eve/v1/session/ses_1")).toBe("ses_1");
    expect(proxiedSession("/eve/v1/session/ses_1/stream")).toBe("ses_1");

    for (const control of ["cancel", "compact", "clear"]) {
      expect(proxiedSession(`/eve/v1/session/ses_1/${control}`)).toBe("ses_1");
    }

    expect(proxiedSession("/eve/v1/session/ses_1/end")).toBeUndefined();
    expect(proxiedSession("/eve/v1/session/ses_1/reset")).toBeUndefined();
    expect(proxiedSession("/eve/v1/session")).toBeUndefined();
    expect(proxiedSession("/eve/v1/info")).toBeUndefined();
    expect(proxiedSession("/eve/v1/session/ses_1/../other")).toBeUndefined();
  });
});

describe("the sidebar row", () => {
  test("is one row per person; later saves keep its id and drop bad entries", async () => {
    const { chats, rows } = await setup();
    const first = createId(ID_PREFIXES.sidebar);
    const chat = chatId();

    await run(chats.saveSidebar(alice, { id: first, pinned: ["page:companies"], folders: [] }));
    await run(
      chats.saveSidebar(alice, {
        id: createId(ID_PREFIXES.sidebar),
        pinned: [`chat:${chat}`, "bogus"],
        folders: [{ id: createId(ID_PREFIXES.folder), name: "Renewals", chatIds: [chat] }],
      }),
    );

    const saved = [...rows().sidebars.values()];

    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ id: first, userId: "alice", pinned: [`chat:${chat}`] });
  });

  test("keeps the Recents order, unless a save leaves it out", async () => {
    const { chats, rows } = await setup();
    const id = createId(ID_PREFIXES.sidebar);
    const [a, b] = [chatId(), chatId()];

    await run(chats.saveSidebar(alice, { id, pinned: [], folders: [], recentOrder: [b, a, "x"] }));
    // An older tab saves pins without the order: the order stays.
    await run(chats.saveSidebar(alice, { id, pinned: ["page:companies"], folders: [] }));

    expect([...rows().sidebars.values()][0]).toMatchObject({ recent: [b, a] });
  });
});

describe("permission modes", () => {
  test("a chat starts in Manual, changes mode, and the agent hears the chat's mode", async () => {
    const { chats, rows, modes } = await setup();
    const id = chatId();

    await run(chats.create(alice, { id, title: "Hi" }));
    expect(rows().chats.get(id)?.permissionMode).toBe("manual");

    await run(chats.update(alice, id, { permissionMode: "bypass" }));
    await run(chats.forward(alice, id, "/eve/v1/session/ses_1", get()));

    expect(modes.at(-1)).toBe("bypass");
  });

  test("a mode changes every chat the person started; Plan changes only its own chat", async () => {
    const { chats, rows } = await setup();

    const [mine, planning, other, bobs, hidden] = [
      chatId(),
      chatId(),
      chatId(),
      chatId(),
      chatId(),
    ];

    await run(chats.create(alice, { id: mine, title: "Mine" }));
    await run(chats.create(alice, { id: planning, title: "Plan" }));
    await run(chats.create(alice, { id: other, title: "Other" }));
    await run(chats.create(bob, { id: bobs, title: "Bob's" }));
    await run(chats.create(mallory, { id: hidden, title: "Elsewhere" }));

    await run(chats.update(alice, planning, { permissionMode: "plan" }));
    expect(rows().chats.get(mine)?.permissionMode).toBe("manual");

    await run(chats.update(alice, mine, { permissionMode: "bypass" }));

    const mode = (id: string) => rows().chats.get(id)?.permissionMode;

    expect([mode(mine), mode(other), mode(planning)]).toEqual(["bypass", "bypass", "plan"]);
    // Other people's chats keep theirs.
    expect([mode(bobs), mode(hidden)]).toEqual(["manual", "manual"]);

    // Running the plan picks a mode for it, so the chat leaves Plan with everyone else.
    await run(chats.update(alice, planning, { permissionMode: "auto" }));

    expect([mode(mine), mode(other), mode(planning)]).toEqual(["auto", "auto", "auto"]);

    // A chat started in a mode puts the others in it too.
    const fresh = chatId();

    await run(chats.create(alice, { id: fresh, title: "New", permissionMode: "manual" }));

    expect([mode(mine), mode(other), mode(fresh)]).toEqual(["manual", "manual", "manual"]);
  });

  test("refuses a mode that doesn't exist", async () => {
    const { chats } = await setup();
    const id = chatId();

    expect(await outcome(chats.create(alice, { id, title: "Hi", permissionMode: "yolo" }))).toBe(
      "Invalid",
    );

    await run(chats.create(alice, { id, title: "Hi", permissionMode: "auto" }));

    expect(await outcome(chats.update(alice, id, { permissionMode: "never" }))).toBe("Invalid");
  });
});

describe("titles from the agent", () => {
  test("names a chat once, and never over a person's title", async () => {
    const { chats, rows } = await setup();
    const named = chatId();
    const renamed = chatId();

    await run(chats.create(alice, { id: named, title: "hi can you list our companies" }));
    await run(chats.create(alice, { id: renamed, title: "Hi" }));
    await run(chats.update(alice, renamed, { title: "My title" }));

    const caller = { userId: "alice", workspaceId: "ws_a" };

    await run(chats.titleFromAgent(caller, "ses_1", "Company list"));
    await run(chats.titleFromAgent(caller, "ses_1", "Something else"));
    await run(chats.titleFromAgent(caller, "ses_2", "Greeting"));

    expect(rows().chats.get(named)?.title).toBe("Company list");
    expect(rows().chats.get(renamed)?.title).toBe("My title");
  });

  test("only for someone who sees the chat", async () => {
    const { chats } = await setup();

    await run(chats.create(alice, { id: chatId(), title: "Hi" }));

    expect(
      await outcome(chats.titleFromAgent({ userId: "bob", workspaceId: "ws_a" }, "ses_1", "X")),
    ).toBe("NotFound");
  });
});

describe("chat kinds", () => {
  const caller = { userId: "alice", workspaceId: "ws_a" };

  test("a turn's tools raise the kind, and a lower kind never lowers it", async () => {
    const { chats, rows } = await setup();
    const id = chatId();

    await run(chats.create(alice, { id, title: "Hi" }));

    expect(rows().chats.get(id)?.kind ?? "chat").toBe("chat");

    // Tools that map to nothing leave a plain chat.
    await run(chats.kindFromAgent(caller, "ses_1", ["bash", "connections__comp__list_controls"]));
    expect(rows().chats.get(id)?.kind ?? "chat").toBe("chat");

    await run(chats.kindFromAgent(caller, "ses_1", ["web_search"]));
    expect(rows().chats.get(id)?.kind).toBe("research");

    await run(chats.kindFromAgent(caller, "ses_1", ["browser", "publish_artifact"]));
    expect(rows().chats.get(id)?.kind).toBe("browser");

    await run(chats.kindFromAgent(caller, "ses_1", ["publish_artifact"]));
    expect(rows().chats.get(id)?.kind).toBe("browser");
  });

  test("raising a kind keeps the chat's place in Recents", async () => {
    const { chats, rows } = await setup();
    const id = chatId();

    await run(chats.create(alice, { id, title: "Hi" }));
    const before = rows().chats.get(id)?.lastMessageAt;

    await run(chats.kindFromAgent(caller, "ses_1", ["browser"]));

    expect(rows().chats.get(id)?.lastMessageAt).toBe(before);
  });

  test("only for someone who sees the chat", async () => {
    const { chats, rows } = await setup();
    const id = chatId();

    await run(chats.create(alice, { id, title: "Hi" }));

    expect(
      await outcome(
        chats.kindFromAgent({ userId: "bob", workspaceId: "ws_a" }, "ses_1", ["browser"]),
      ),
    ).toBe("NotFound");
    expect(
      await outcome(
        chats.kindFromAgent({ userId: "alice", workspaceId: "ws_b" }, "ses_1", ["browser"]),
      ),
    ).toBe("NotFound");
    expect(await outcome(chats.kindFromAgent(caller, "ses_none", ["browser"]))).toBe("NotFound");
    expect(rows().chats.get(id)?.kind ?? "chat").toBe("chat");
  });

  test("a capture made in a chat makes it an evidence chat, by session or chat id", async () => {
    const { chats, rows } = await setup();
    const bySession = chatId();
    const byId = chatId();

    await run(chats.create(alice, { id: bySession, title: "One" }));
    await run(chats.create(alice, { id: byId, title: "Two" }));
    await run(chats.kindFromAgent(caller, "ses_1", ["browser"]));

    await run(chats.kindFromCapture(caller, "ses_1"));
    await run(chats.kindFromCapture(caller, byId));

    expect(rows().chats.get(bySession)?.kind).toBe("evidence");
    expect(rows().chats.get(byId)?.kind).toBe("evidence");

    // Evidence is the top: a later turn's tools don't move it.
    await run(chats.kindFromAgent(caller, "ses_1", ["web_search"]));
    expect(rows().chats.get(bySession)?.kind).toBe("evidence");
  });

  test("a capture never raises another person's or workspace's chat", async () => {
    const { chats, rows } = await setup();
    const id = chatId();

    await run(chats.create(alice, { id, title: "Hi" }));
    await run(chats.kindFromCapture({ userId: "bob", workspaceId: "ws_a" }, id));
    await run(chats.kindFromCapture({ userId: "alice", workspaceId: "ws_b" }, "ses_1"));
    await run(chats.kindFromCapture(caller, "ses_unknown"));

    expect(rows().chats.get(id)?.kind ?? "chat").toBe("chat");
  });
});

describe("record chats", () => {
  test("a chat about a record tells the agent which record, on every message", async () => {
    const { chats, rows, records } = await setup();
    const id = chatId();
    const vendorId = createId(ID_PREFIXES.vendor);

    await run(
      chats.create(alice, {
        id,
        title: "Research",
        recordKind: "vendor",
        recordId: vendorId,
      }),
    );

    expect(rows().chats.get(id)).toMatchObject({ recordKind: "vendor", recordId: vendorId });

    await run(chats.forward(alice, id, "/eve/v1/session/ses_1", get()));

    expect(records.at(-1)).toBe(`vendor ${vendorId}`);
  });

  test("refuses an unknown kind, a mismatched id, or half a record", async () => {
    const { chats } = await setup();
    const base = { title: "Research" };
    const riskId = createId(ID_PREFIXES.risk);

    for (const record of [
      { recordKind: "invoice", recordId: riskId },
      { recordKind: "policy", recordId: riskId },
      { recordKind: "company", recordId: createId(ID_PREFIXES.company) },
      { recordKind: "risk", recordId: null },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each case runs alone.
      expect(await outcome(chats.create(alice, { ...base, ...record, id: chatId() }))).toBe(
        "Invalid",
      );
    }
  });
});

test("composer intent uses the private chat context and falls back to prefix matches", async () => {
  const { store, agent, kv } = await setup();
  const id = chatId();
  const prompt = "Review vendors that need attention";
  const states: unknown[] = [];

  const chats = await build({
    store,
    agent,
    kv,
    jev: {
      async decide(input) {
        states.push(input.state);

        return {
          model: "test",
          answers: { intent: { type: "choice", choice: "prompt_1", probability: 1 } },
        };
      },
    },
  });

  await run(chats.create(alice, { id, title: "Vendor review" }));
  expect(await outcome(chats.recommend(bob, id, "renewals"))).toBe("NotFound");
  expect(states).toHaveLength(0);
  expect((await run(chats.recommend(alice, id, "renewals")))[0]).toBe(prompt);
  expect(states[0]).toMatchObject({ draft: "renewals", chat: "Vendor review" });
  const offline = await build({ store, agent, kv });
  expect(await run(offline.recommend(alice, null, "review ven"))).toEqual([prompt]);
  expect(await run(offline.recommend(alice, null, "the"))).toEqual([]);
  expect(await run(offline.recommend(alice, null, "unrelated"))).toEqual([]);
});

test("a workflow step and a person's checks have distinct recommendation sets", async () => {
  const { chats } = await setup();
  const subject = { kind: "workflow", id: "wf_1", name: "Access review", detail: "Notify owners" };
  const workflow = await run(chats.recommend(alice, null, "", subject));
  expect(workflow.every((prompt) => prompt.includes("Access review"))).toBe(true);
  expect(workflow.some((prompt) => prompt.includes("Notify owners"))).toBe(true);

  const personPrompts = await run(
    chats.recommend(alice, null, "", { kind: "person", id: "person_a", name: "Alice" }),
  );

  expect(personPrompts.every((prompt) => prompt.includes("Alice"))).toBe(true);
  expect(personPrompts.some((prompt) => prompt.includes("checks"))).toBe(true);
});

describe("the desktop relay's ticket path (ADR 0045, 0047)", () => {
  test("names the relay or view socket of the same browser, and nothing else", () => {
    expect(relayTicketSocketPath("/eve/v1/browser/brw_1/relay/ticket")).toBe(
      "/eve/v1/browser/brw_1/relay/ws",
    );
    expect(relayTicketSocketPath("/eve/v1/browser/brw_1/view/ticket")).toBe(
      "/eve/v1/browser/brw_1/view/ws",
    );
    expect(relayTicketSocketPath("/eve/v1/browser/brw_1/relay/up")).toBeNull();
    expect(relayTicketSocketPath("/eve/v1/browser/a/b/relay/ticket")).toBeNull();
    expect(relayTicketSocketPath("/eve/v1/session/ses_1/ticket")).toBeNull();
  });
});
