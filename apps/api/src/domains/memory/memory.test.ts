import { describe, expect, test } from "bun:test";
import { Invalid, NoActiveWorkspace, NotFound, UpstreamUnavailable } from "@comp/core/api";
import type { BrandResearch } from "@comp/core/brand";
import { type MemoryStore, memoryNamespace } from "@comp/memory";
import { createInMemoryStore } from "@comp/memory/testing";
import { type BatchKv, createMemoryKv } from "@comp/core/kv";
import { Effect, Exit, Layer, ManagedRuntime, References } from "effect";
import { TestClock } from "effect/testing";
import { StoreError } from "../../platform/failures.ts";
import { Kv } from "../../platform/kv.ts";
import {
  copiedSourceId,
  newNoteSourceId,
  RESEARCH_SOURCE,
  storeSourceId,
  toMemoryGraph,
} from "@comp/core/memory";
import { BACKFILL_KEY, Memory, type MemoryService, subjectOf } from "./memory.ts";
import { MemoryBackend } from "./memory-backend.ts";
import { backendStore, websiteResearch } from "./memory-backend-adapter.ts";
import { MemoryCopies } from "./memory-copies.ts";
import { type CopyAgain, FOLLOW_FOR_MS, type MemoryCopyJob, RACE_DELAY_MS } from "./memory-copy.ts";
import { createInMemoryCopyQueue } from "./memory-copy-memory.ts";
import { MemoryDirectory } from "./memory-directory.ts";
import { createMemoryDirectory } from "./memory-directory-memory.ts";
import { type CopyOwner, MemoryMirror, PENDING_GRACE_MS } from "./memory-mirror.ts";
import { createMemoryMirror } from "./memory-mirror-memory.ts";

const START = Date.parse("2026-11-26T12:00:00Z");

const now = () => new Date(START);

const CONTACT = "ctc_wile00000000000000000000";

const DEAL = "del_rockets00000000000000000";

const ACME = "com_acme00000000000000000000";

const BETA = "com_beta00000000000000000000";

const ARCHIVED = "ctc_gone00000000000000000000";

const acme: BrandResearch = {
  domain: "acme.test",
  name: "Acme",
  brandProfile:
    '{"logos":[{"url":"https://assets.example/wordmark.svg"}],"colors":[{"hex":"#123456"}]}',
  websiteStyleguide:
    '{"typography":{"fontFamily":"Acme Sans"},"components":{"button":{"css":"border-radius: 4px"}}}',
  description: "Acme sells rockets to coyotes.",
  slogan: null,
  industries: ["Aerospace — Rockets"],
  address: "1 Desert Road, Arizona",
  socials: [],
  links: {},
  email: null,
  phone: null,
  stock: null,
  homepage: "# Acme\n\nFast rockets, delivered.",
};

function ns(workspaceId: string, companyId?: string) {
  return memoryNamespace(
    "test",
    workspaceId,
    companyId ? { type: "company", companyId } : { type: "workspace" },
  );
}

/**
 * Counts each store call, and can hold a method's answer (read before the hold) until a test
 * lets it go, to race a read against a write.
 */
function counting(store: MemoryStore) {
  type Method = Exclude<keyof MemoryStore, "name">;

  const calls = new Map<Method, number>();
  const holds = new Map<Method, Promise<void>>();

  const track = async <A>(method: Method, work: () => Promise<A>) => {
    calls.set(method, (calls.get(method) ?? 0) + 1);

    const answer = await work();

    await holds.get(method);

    return answer;
  };

  const counted: MemoryStore = {
    name: store.name,
    describeNamespace: (...args) =>
      track("describeNamespace", () => store.describeNamespace(...args)),
    putSource: (...args) => track("putSource", () => store.putSource(...args)),
    deleteSource: (...args) => track("deleteSource", () => store.deleteSource(...args)),
    listSources: (...args) => track("listSources", () => store.listSources(...args)),
    getSource: (...args) => track("getSource", () => store.getSource(...args)),
    listFacts: (...args) => track("listFacts", () => store.listFacts(...args)),
    search: (...args) => track("search", () => store.search(...args)),
    profile: (...args) => track("profile", () => store.profile(...args)),
    forgetFacts: (...args) => track("forgetFacts", () => store.forgetFacts(...args)),
    graph: (...args) => track("graph", () => store.graph(...args)),
    deleteNamespace: (...args) => track("deleteNamespace", () => store.deleteNamespace(...args)),
  };

  return {
    counted,
    calls: (method: Method) => calls.get(method) ?? 0,
    /** Holds `method`'s answers until the returned function is called. */
    hold(method: Method) {
      const held = Promise.withResolvers<void>();

      holds.set(method, held.promise);

      return () => {
        holds.delete(method);
        held.resolve();
      };
    },
  };
}

/** A mirror call that fails. */
const mirrorDown = () => Effect.fail(new StoreError({ operation: "test", cause: "down" }));

/** The runtime of the test that is running: tests in a file run one at a time. */
let current: ManagedRuntime.ManagedRuntime<Memory, never> | undefined;

function runtime() {
  if (!current) throw new Error("Call setup() first");

  return current;
}

/** Runs an effect in the test's runtime, on its test clock. */
const run = <A, E>(effect: Effect.Effect<A, E, Memory>) => runtime().runPromise(effect);

const runExit = <A, E>(effect: Effect.Effect<A, E, Memory>) => runtime().runPromiseExit(effect);

/** A Kv that is down: every call fails. */
const downKv: BatchKv = {
  get: () => Promise.reject(new Error("down")),
  getMany: () => Promise.reject(new Error("down")),
  set: () => Promise.reject(new Error("down")),
  take: () => Promise.reject(new Error("down")),
  increment: () => Promise.reject(new Error("down")),
  delete: () => Promise.reject(new Error("down")),
};

async function setup(
  options: {
    store?: boolean;
    kv?: BatchKv;
    mirrorDown?: boolean;
    forgetDown?: boolean;
    putDown?: boolean;
  } = {},
) {
  let time = START;
  const store = createInMemoryStore({ now });
  const calls = counting(store);
  const researched: string[] = [];
  const kv = options.kv ?? createMemoryKv(() => time);
  const queue = createInMemoryCopyQueue();

  const copy = createMemoryMirror({
    memories: [
      { workspaceId: "ws1", companyId: null, contactId: null, dealId: null },
      { workspaceId: "ws1", companyId: ACME, contactId: null, dealId: null },
      { workspaceId: "ws1", companyId: BETA, contactId: null, dealId: null },
      { workspaceId: "ws1", companyId: null, contactId: CONTACT, dealId: null },
      { workspaceId: "ws1", companyId: null, contactId: null, dealId: DEAL },
      { workspaceId: "ws1", companyId: null, contactId: ARCHIVED, dealId: null, archived: true },
      { workspaceId: "ws2", companyId: null, contactId: null, dealId: null },
    ],
  });

  const counted: MemoryStore = options.putDown
    ? { ...calls.counted, putSource: () => Promise.reject(new Error("down")) }
    : calls.counted;

  const companies = [
    {
      id: "com_acme00000000000000000000",
      workspaceId: "ws1",
      name: "Acme",
      domain: "acme.test",
    },
    { id: "com_beta00000000000000000000", workspaceId: "ws1", name: "Beta Labs", domain: null },
    {
      id: "com_other0000000000000000000",
      workspaceId: "ws2",
      name: "Acme",
      domain: "acme.test",
    },
  ];

  const mirror = options.mirrorDown
    ? { ...copy.mirror, forget: mirrorDown, replace: mirrorDown }
    : options.forgetDown
      ? { ...copy.mirror, forget: mirrorDown }
      : copy.mirror;

  const directory = createMemoryDirectory({
    members: ["ws1:alice", "ws1:bob", "ws2:mallory"],
    workspaces: [
      { id: "ws1", name: "Roadrunner Inc", website: "https://acme.test" },
      { id: "ws2", name: "Other", website: "https://other.test" },
    ],
    companies,
    contacts: [
      {
        id: CONTACT,
        workspaceId: "ws1",
        name: "Wile Coyote",
        title: "Head of Procurement",
        companyName: "Acme",
      },
    ],
    deals: [{ id: DEAL, workspaceId: "ws1", name: "Acme rockets", companyName: "Acme" }],
    users: { alice: "Alice" },
  });

  const research = websiteResearch({
    research: async (website) => {
      researched.push(website);

      return website.includes("acme") ? acme : null;
    },
  });

  // The service from its layer, over memory doubles, on a test clock set to START; quiet logs.
  await current?.dispose();

  current = ManagedRuntime.make(
    Layer.mergeAll(
      Memory.layer.pipe(
        Layer.provide([
          Layer.succeed(MemoryBackend, {
            prefix: "test",
            store: options.store === false ? null : backendStore(counted),
            research,
          }),
          Layer.succeed(MemoryDirectory, directory),
          Layer.succeed(MemoryMirror, mirror),
          Layer.succeed(MemoryCopies, queue.copies),
          Layer.succeed(Kv, kv),
        ]),
      ),
      Layer.effectDiscard(TestClock.setTime(START)).pipe(Layer.provideMerge(TestClock.layer())),
      Layer.succeed(References.MinimumLogLevel, "None"),
    ),
  );

  const raw = await run(
    Effect.gen(function* () {
      return yield* Memory;
    }),
  );

  /** Moves the test clock, and the Kv's, on by `ms`. */
  const clock = {
    advance: async (ms: number) => {
      time += ms;
      await run(TestClock.adjust(ms));
    },
  };

  /** Waits for the background work started so far (a note's store write), and any it started. */
  const settled = () => run(raw.settled);

  /** The calls that run off the request path, as Promises the tests await. */
  const promised = {
    researchWorkspace: (workspaceId: string) => run(raw.researchWorkspace(workspaceId)),
    researchCompany: (workspaceId: string, companyId: string) =>
      run(raw.researchCompany(workspaceId, companyId)),
    companyRemoved: (workspaceId: string, companyId: string) =>
      run(raw.companyRemoved(workspaceId, companyId)),
    copy: (job: MemoryCopyJob) => run(raw.copy(job)),
    backfill: () => run(raw.backfill()),
    agent: {
      brandGuidelines: (...args: Parameters<MemoryService["agent"]["brandGuidelines"]>) =>
        run(raw.agent.brandGuidelines(...args)),
      knowledge: (...args: Parameters<MemoryService["agent"]["knowledge"]>) =>
        run(raw.agent.knowledge(...args)),
      recall: (...args: Parameters<MemoryService["agent"]["recall"]>) =>
        run(raw.agent.recall(...args)),
      companies: (...args: Parameters<MemoryService["agent"]["companies"]>) =>
        run(raw.agent.companies(...args)),
      search: (...args: Parameters<MemoryService["agent"]["search"]>) =>
        run(raw.agent.search(...args)),
      remember: (...args: Parameters<MemoryService["agent"]["remember"]>) =>
        run(raw.agent.remember(...args)),
      forget: (...args: Parameters<MemoryService["agent"]["forget"]>) =>
        run(raw.agent.forget(...args)),
      research: (...args: Parameters<MemoryService["agent"]["research"]>) =>
        run(raw.agent.research(...args)),
    },
  };

  /** The service itself, with its copy job as a Promise. */
  const service = { ...raw, copy: promised.copy };

  /**
   * The service as most tests use it: a note gets a fresh id, and the call waits for the store
   * write behind it, as the old synchronous note did.
   */
  const memory = {
    ...raw,
    ...promised,
    addNote: (actor: Actor, input: Target & { text: string; id?: string }) =>
      raw.addNote(actor, { ...input, id: input.id ?? newNoteSourceId() }).pipe(
        Effect.tap(() => raw.settled),
        Effect.asVoid,
      ),
  };

  return {
    memory,
    service,
    settled,
    store,
    researched,
    copy,
    queue,
    kv,
    calls,
    clock,
    companies,
  };
}

type Actor = Parameters<MemoryService["addNote"]>[0];

const alice = { userId: "alice", activeWorkspaceId: "ws1" };

/** Runs the queued copy jobs, and the jobs they queue again, as a worker would; `rounds` at most. */
async function drain(
  ctx: {
    memory: { copy: (job: MemoryCopyJob) => Promise<CopyAgain | null> };
    queue: ReturnType<typeof createInMemoryCopyQueue>;
  },
  rounds = 5,
): Promise<void> {
  const jobs = ctx.queue.take();

  if (jobs.length === 0 || rounds === 0) return;

  const again = await Promise.all(jobs.map(({ job }) => ctx.memory.copy(job)));

  for (const next of again) if (next) await run(ctx.queue.copies.enqueue(next.job, next.delayMs));

  await drain(ctx, rounds - 1);
}

/** Copies run off the request path: wait (a bounded number of ticks) until `done` holds. */
async function eventually(done: () => boolean, ticks = 50): Promise<void> {
  if (done() || ticks === 0) {
    expect(done()).toBe(true);

    return;
  }

  await Bun.sleep(1);
  await eventually(done, ticks - 1);
}

type Target = { companyId?: string; contactId?: string; dealId?: string };

const newest = (a: { createdAt: string }, b: { createdAt: string }) =>
  b.createdAt.localeCompare(a.createdAt);

/**
 * The graph a client draws from the copy of one memory, once the queued copies have run: that
 * memory's rows, newest first, with the store's source ids (as `apps/web` maps them). `title` is
 * the core's name, which the client takes from the synced record.
 */
async function drawn(ctx: Awaited<ReturnType<typeof setup>>, target: Target, title: string) {
  await drain(ctx);

  const mine = (row: CopyOwner) =>
    row.workspaceId === "ws1" &&
    row.companyId === (target.companyId ?? null) &&
    row.contactId === (target.contactId ?? null) &&
    row.dealId === (target.dealId ?? null);

  return toMemoryGraph(
    "ns",
    {
      sources: ctx.copy
        .sources()
        .filter(mine)
        .toSorted(newest)
        .map((source) => ({
          id: storeSourceId(source.id),
          kind: source.kind,
          title: source.title,
          summary: source.summary,
          status: source.status,
          createdAt: source.createdAt,
          updatedAt: source.updatedAt,
        })),
      facts: ctx.copy
        .rows()
        .filter(mine)
        .toSorted(newest)
        .map((fact) => ({
          id: fact.id,
          sourceId: fact.sourceId && storeSourceId(fact.sourceId),
          text: fact.text,
          isStatic: fact.isStatic,
          isLatest: fact.isLatest,
          isForgotten: fact.isForgotten,
          version: fact.version,
          createdAt: fact.createdAt,
          updatedAt: fact.updatedAt,
        })),
    },
    { kind: (subjectOf(target) ?? { type: "workspace" }).type, title },
  );
}

describe("website research", () => {
  test("repeated workspace research keeps branding in its own source", async () => {
    const { memory, store } = await setup();

    await memory.researchWorkspace("ws1");
    await memory.researchWorkspace("ws1");

    const sources = store.sources(ns("ws1"));

    expect(sources).toHaveLength(2);
    const core = sources.find((source) => source.sourceId === RESEARCH_SOURCE);
    expect(core?.content).not.toContain("Acme Sans");
    expect(core?.kind).toBe("website_research");
    expect(core?.content).toContain("Acme sells rockets to coyotes.");
    expect(core?.content).toContain("retrieved on 2026-11-26");
    const result = await memory.agent.brandGuidelines({ userId: "alice", workspaceId: "ws1" }, {});
    expect(result.ok && result.value.source).toContain("Acme Sans");
    expect(result.ok && result.value.source).toContain("https://assets.example/wordmark.svg");
    expect(store.context(ns("ws1"))).toContain("Roadrunner Inc");
  });

  test("a company is researched into its own namespace, only when it has a domain", async () => {
    const { memory, store, researched } = await setup();

    await memory.researchCompany("ws1", "com_acme00000000000000000000");
    await memory.researchCompany("ws1", "com_beta00000000000000000000");

    expect(researched).toEqual(["acme.test"]);
    expect(store.sources(ns("ws1", "com_acme00000000000000000000"))).toHaveLength(2);
    expect(store.context(ns("ws1", "com_acme00000000000000000000"))).toContain(
      "that Roadrunner Inc tracks",
    );
  });

  test("nothing is written when research finds nothing", async () => {
    const { memory, store } = await setup();

    await memory.researchWorkspace("ws2");

    expect(store.namespaces()).toEqual([]);
  });
});

describe("members", () => {
  test("read notes and research, and forget a fact", async () => {
    const { memory } = await setup();

    await memory.researchWorkspace("ws1");
    await run(memory.addNote(alice, { text: "We close deals in Q4." }));

    const knowledge = await run(memory.knowledge(alice, {}));

    expect(knowledge.enabled).toBe(true);
    expect(knowledge.facts.map((fact) => fact.text)).toContain("We close deals in Q4.");
    expect(knowledge.sources.map((source) => source.title)).toContain("Note from Alice");
    expect(knowledge.profile.map((fact) => fact.text)).toContain(
      "Description: Acme sells rockets to coyotes.",
    );

    const fact = knowledge.facts.find((entry) => entry.text === "We close deals in Q4.");

    await run(memory.forget(alice, { factId: fact?.id ?? "" }));

    const after = await run(memory.knowledge(alice, {}));

    expect(after.facts.map((entry) => entry.text)).not.toContain("We close deals in Q4.");
  });

  test("can't read another workspace or a company outside their own", async () => {
    const { memory } = await setup();

    const outsider = await run(
      Effect.flip(memory.knowledge({ userId: "mallory", activeWorkspaceId: "ws1" }, {})),
    );

    expect(outsider).toBeInstanceOf(NoActiveWorkspace);

    const foreign = await run(
      Effect.flip(memory.knowledge(alice, { companyId: "com_other0000000000000000000" })),
    );

    expect(foreign).toBeInstanceOf(NotFound);

    const note = await run(
      Effect.flip(
        memory.addNote(alice, { companyId: "com_other0000000000000000000", text: "Mine now" }),
      ),
    );

    expect(note).toBeInstanceOf(NotFound);
  });

  test("an empty note is refused", async () => {
    const { memory } = await setup();

    const error = await run(Effect.flip(memory.addNote(alice, { text: "  " })));

    expect(error).toBeInstanceOf(Invalid);
  });

  test("with memory off, reads are empty and writes say why", async () => {
    const { memory } = await setup({ store: false });

    expect(await run(memory.knowledge(alice, {}))).toEqual({
      enabled: false,
      profile: [],
      facts: [],
      sources: [],
    });

    const error = await run(Effect.flip(memory.addNote(alice, { text: "Hi" })));

    expect(error).toBeInstanceOf(UpstreamUnavailable);
  });
});

const acmeSpace = () => ns("ws1", ACME);

const acmeJob = (): MemoryCopyJob => ({
  namespace: acmeSpace(),
  workspaceId: "ws1",
  companyId: ACME,
  contactId: null,
  dealId: null,
  follows: 0,
  since: null,
});

/** A note on Acme through the service itself: it answers before the store write. */
const addToAcme = (ctx: Awaited<ReturnType<typeof setup>>, id: string, text = "Uses Postgres.") =>
  run(ctx.service.addNote(alice, { companyId: ACME, id, text }));

describe("a member's note is optimistic (ADR 0037)", () => {
  test("its processing row and txid come back before the store is written", async () => {
    const ctx = await setup();
    const id = newNoteSourceId();
    const release = ctx.calls.hold("describeNamespace");

    const { txid } = await addToAcme(ctx, id);

    expect(Number.isSafeInteger(txid)).toBe(true);
    expect(ctx.copy.sources()).toEqual([
      {
        id: copiedSourceId(ACME, id),
        workspaceId: "ws1",
        companyId: ACME,
        contactId: null,
        dealId: null,
        kind: "member_note",
        title: "Note from Alice",
        summary: null,
        status: "processing",
        createdAt: new Date(START).toISOString(),
        updatedAt: new Date(START).toISOString(),
      },
    ]);
    expect(ctx.calls.calls("putSource")).toBe(0);
    expect(ctx.queue.queued()).toEqual([]);

    release();
    await ctx.settled();

    expect(ctx.store.sources(acmeSpace()).map((source) => source.sourceId)).toEqual([id]);
    expect(ctx.queue.queued().map(({ job }) => job.namespace)).toEqual([acmeSpace()]);

    await drain(ctx);

    expect(ctx.copy.sources().map((source) => source.id)).toEqual([copiedSourceId(ACME, id)]);
    expect(ctx.copy.rows().map((fact) => fact.text)).toEqual(["Uses Postgres."]);
  });

  test("a failed store write drops its row, and a copy follows", async () => {
    const ctx = await setup({ putDown: true });

    await addToAcme(ctx, newNoteSourceId());

    expect(ctx.copy.sources()).toHaveLength(1);

    await ctx.settled();

    expect(ctx.copy.sources()).toEqual([]);
    expect(ctx.queue.queued().map(({ job }) => job.namespace)).toEqual([acmeSpace()]);
  });

  test("a copy keeps the note while the store doesn't list it, until its grace ends", async () => {
    const ctx = await setup();
    const id = newNoteSourceId();
    const release = ctx.calls.hold("describeNamespace");

    await addToAcme(ctx, id);

    expect(await ctx.service.copy(acmeJob())).not.toBeNull();
    expect(ctx.copy.sources().map((source) => source.id)).toEqual([copiedSourceId(ACME, id)]);

    await ctx.clock.advance(PENDING_GRACE_MS);

    await ctx.service.copy(acmeJob());

    expect(ctx.copy.sources()).toEqual([]);

    // The store write lands late: the copy it queues brings the note back.
    release();
    await ctx.settled();
    await drain(ctx);

    expect(ctx.copy.sources().map((source) => source.id)).toEqual([copiedSourceId(ACME, id)]);
  });

  test("a malformed or taken id is refused, and nothing is written", async () => {
    const ctx = await setup();
    const id = newNoteSourceId();

    const malformed = ["", "note-1", "website-research", `${ACME}:${id}`, id.toUpperCase()];

    const errors = await Promise.all(
      malformed.map((bad) => run(Effect.flip(ctx.service.addNote(alice, { id: bad, text: "Hi" })))),
    );

    expect(errors.every((error) => error instanceof Invalid)).toBe(true);

    expect(ctx.copy.sources()).toEqual([]);

    await addToAcme(ctx, id);
    await ctx.settled();

    expect(
      await run(Effect.flip(ctx.service.addNote(alice, { companyId: ACME, id, text: "Again." }))),
    ).toBeInstanceOf(Invalid);
    expect(ctx.store.sources(acmeSpace())).toHaveLength(1);
    expect(ctx.calls.calls("putSource")).toBe(1);
  });
});

describe("the agent", () => {
  const caller = { userId: "alice", workspaceId: "ws1" };

  test("personal feedback stays with its member across chats and corrections", async () => {
    const { memory } = await setup();
    await memory.agent.remember(caller, {
      scope: "personal",
      kind: "agent_fact",
      text: "Use shorter headings.",
    });
    const found = await memory.agent.search(caller, { scope: "personal", query: "headings" });

    if (!found.ok || !found.value[0]) throw new Error("Missing preference");
    await memory.agent.remember(caller, {
      scope: "personal",
      kind: "agent_fact",
      text: "Use descriptive headings.",
      replaces: found.value[0].factId,
    });
    const own = await memory.agent.recall(caller, "Unrelated project");
    const other = await memory.agent.recall({ ...caller, userId: "bob" }, "headings");
    expect(own.ok && own.value.preferences).toEqual(["Use descriptive headings."]);
    expect(other.ok && other.value.preferences).toEqual([]);
    expect(own.ok && own.value.workspace.profile).toEqual([]);
  });

  test("recalls the workspace and the companies a message names, nothing from elsewhere", async () => {
    const { memory } = await setup();

    await memory.agent.remember(caller, { kind: "agent_fact", text: "We sell anvils." });
    await memory.agent.remember(caller, {
      kind: "agent_fact",
      companyId: "com_acme00000000000000000000",
      text: "Acme renews in March.",
    });
    await memory.agent.remember(
      { userId: "mallory", workspaceId: "ws2" },
      {
        kind: "agent_fact",
        companyId: "com_other0000000000000000000",
        text: "Acme owes us money.",
      },
    );

    const result = await memory.agent.recall(caller, "When does Acme renew?");

    if (!result.ok) throw new Error(result.message);

    expect(result.value.workspace.name).toBe("Roadrunner Inc");
    expect(result.value.workspace.profile).toContain("We sell anvils.");
    expect(result.value.companies).toHaveLength(1);
    expect(result.value.companies[0]?.profile).toContain("Acme renews in March.");
    expect(JSON.stringify(result.value)).not.toContain("owes us money");
  });

  test("a replacing fact forgets the one it corrects", async () => {
    const { memory } = await setup();

    await memory.agent.remember(caller, {
      kind: "agent_fact",
      companyId: "com_acme00000000000000000000",
      text: "Acme's champion is Wile.",
    });

    const [old] = await (async () => {
      const result = await memory.agent.search(caller, {
        companyId: "com_acme00000000000000000000",
        query: "Acme champion Wile",
      });

      return result.ok ? result.value : [];
    })();

    await memory.agent.remember(caller, {
      kind: "agent_fact",
      companyId: "com_acme00000000000000000000",
      text: "Acme's champion is now Road.",
      replaces: old?.factId,
    });

    const knowledge = await run(
      memory.knowledge(alice, { companyId: "com_acme00000000000000000000" }),
    );

    expect(knowledge.facts.map((fact) => fact.text)).toEqual(["Acme's champion is now Road."]);
  });

  test("a non-member or a foreign company is refused", async () => {
    const { memory } = await setup();

    expect(
      await memory.agent.recall({ userId: "mallory", workspaceId: "ws1" }, "anything"),
    ).toMatchObject({ ok: false, status: 403 });

    expect(
      await memory.agent.remember(caller, {
        kind: "email",
        companyId: "com_other0000000000000000000",
        text: "x",
      }),
    ).toMatchObject({ ok: false, status: 404 });
  });

  test("a removed company's memory is deleted", async () => {
    const { memory, store } = await setup();

    await memory.agent.remember(caller, {
      kind: "agent_fact",
      companyId: "com_acme00000000000000000000",
      text: "x",
    });
    await memory.companyRemoved("ws1", "com_acme00000000000000000000");

    expect(store.namespaces()).not.toContain(ns("ws1", "com_acme00000000000000000000"));
  });
});

describe("the graph drawn from the copy", () => {
  test("draws each source with its facts, and search points back at the source", async () => {
    const ctx = await setup();
    const { memory } = ctx;

    await memory.researchWorkspace("ws1");
    await run(memory.addNote(alice, { text: "We close deals in Q4." }));

    const graph = await drawn(ctx, {}, "Roadrunner Inc");

    expect(graph.documents.map((document) => document.documentType).toSorted()).toEqual([
      "member_note",
      "website_research",
      "workspace",
    ]);
    expect(graph.totals.sources).toBe(3);
    const branding = graph.documents.find((document) => document.id === "website-branding");
    expect(branding?.memories[0]?.memoryRelations).toEqual({ [RESEARCH_SOURCE]: "derives" });

    const note = graph.documents.find((document) => document.documentType === "member_note");

    expect(note?.memories.map((fact) => fact.memory)).toEqual(["We close deals in Q4."]);

    const hits = await run(memory.search(alice, { q: "close deals Q4" }));

    expect(hits[0]?.sourceId).toBe(note?.id);
  });

  test("a company outside the workspace is refused", async () => {
    const { memory } = await setup();
    const other = { companyId: "com_other0000000000000000000" };

    expect(await run(Effect.flip(memory.knowledge(alice, other)))).toBeInstanceOf(NotFound);
    expect(await run(Effect.flip(memory.search(alice, { ...other, q: "rockets" })))).toBeInstanceOf(
      NotFound,
    );
  });
});

describe("a source", () => {
  test("opens with its text, and deleting it removes its facts", async () => {
    const ctx = await setup();
    const { memory } = ctx;

    await run(memory.addNote(alice, { text: "We close deals in Q4." }));

    const note = (await drawn(ctx, {}, "Roadrunner Inc")).documents.find(
      (document) => document.documentType === "member_note",
    );

    const source = await run(memory.source(alice, { id: note?.id ?? "" }));

    expect(source.content).toBe("We close deals in Q4.");
    expect(source.kind).toBe("member_note");

    await run(memory.deleteSource(alice, { id: source.id }));

    expect((await drawn(ctx, {}, "Roadrunner Inc")).documents).toEqual([]);

    const missing = await run(Effect.flip(memory.source(alice, { id: source.id })));

    expect(missing).toBeInstanceOf(NotFound);
  });
});

describe("contact and deal memory", () => {
  test.each([{ contactId: CONTACT }, { dealId: DEAL }])(
    "the agent reads saved record knowledge without needing a matching query: %j",
    async (target) => {
      const { memory } = await setup();

      await run(memory.addNote(alice, { ...target, text: "Prefers email." }));
      await run(memory.addNote(alice, { text: "Workspace-only fact." }));

      const result = await memory.agent.knowledge({ userId: "alice", workspaceId: "ws1" }, target);

      expect(result.ok).toBe(true);

      if (!result.ok) throw new Error(result.message);

      expect(result.value.facts.map((fact) => fact.text)).toEqual(["Prefers email."]);
      expect(result.value.sources).toHaveLength(1);
      expect(
        await memory.agent.knowledge({ userId: "mallory", workspaceId: "ws2" }, target),
      ).toMatchObject({ ok: false, status: 404 });
      expect(
        await memory.agent.knowledge({ userId: "mallory", workspaceId: "ws1" }, target),
      ).toMatchObject({ ok: false, status: 403 });
    },
  );

  test("an unavailable memory is reported to the agent, not returned as empty knowledge", async () => {
    const { memory } = await setup({ store: false });

    expect(
      await memory.agent.knowledge({ userId: "alice", workspaceId: "ws1" }, { contactId: CONTACT }),
    ).toMatchObject({ ok: false, status: 502 });
  });

  test("a note on a contact or a deal stays in that record's own memory", async () => {
    const { memory, store } = await setup();

    await run(memory.addNote(alice, { contactId: CONTACT, text: "Wile prefers email." }));
    await run(memory.addNote(alice, { dealId: DEAL, text: "Budget is 40k." }));

    const contact = await run(memory.knowledge(alice, { contactId: CONTACT }));
    const deal = await run(memory.knowledge(alice, { dealId: DEAL }));
    const workspace = await run(memory.knowledge(alice, {}));

    expect(contact.facts.map((fact) => fact.text)).toEqual(["Wile prefers email."]);
    expect(deal.facts.map((fact) => fact.text)).toEqual(["Budget is 40k."]);
    expect(workspace.facts).toEqual([]);
    expect(store.namespaces()).toContain(
      memoryNamespace("test", "ws1", { type: "contact", contactId: CONTACT }),
    );
  });

  test.each([
    { target: { contactId: CONTACT }, kind: "contact", title: "Wile Coyote" },
    { target: { dealId: DEAL }, kind: "deal", title: "Acme rockets" },
  ])("a $kind's first note is an openable core source", async ({ target, kind, title }) => {
    const ctx = await setup();
    const { memory } = ctx;

    await run(memory.addNote(alice, { ...target, text: "Budget is 40k." }));

    const graph = await drawn(ctx, target, title);

    expect(graph.documents).toHaveLength(1);
    expect(graph.documents[0]).toMatchObject({
      title,
      documentType: kind,
    });
    expect(graph.documents[0]?.memories.map((fact) => fact.memory)).toEqual(["Budget is 40k."]);
    expect(
      await run(memory.source(alice, { ...target, id: graph.documents[0]?.id ?? "" })),
    ).toMatchObject({ kind: "member_note", content: "Budget is 40k." });
  });

  test("an unknown record, or more than one record, is refused", async () => {
    const { memory } = await setup();

    const missing = await run(
      Effect.flip(memory.knowledge(alice, { contactId: "ctc_none00000000000000000000" })),
    );

    expect(missing).toBeInstanceOf(NotFound);

    const both = await run(
      Effect.flip(memory.knowledge(alice, { contactId: CONTACT, dealId: DEAL })),
    );

    expect(both).toBeInstanceOf(Invalid);

    const research = await run(Effect.flip(memory.research(alice, { contactId: CONTACT })));

    expect(research).toBeInstanceOf(Invalid);
  });

  test("the agent remembers about a contact; another workspace can't reach it", async () => {
    const { memory } = await setup();

    await memory.agent.remember(
      { userId: "alice", workspaceId: "ws1" },
      { kind: "agent_fact", contactId: CONTACT, text: "Wile reports to the CFO." },
    );

    const hits = await memory.agent.search(
      { userId: "alice", workspaceId: "ws1" },
      { contactId: CONTACT, query: "Wile reports" },
    );

    expect(hits.ok && hits.value.map((hit) => hit.text)).toEqual(["Wile reports to the CFO."]);

    expect(
      await memory.agent.search(
        { userId: "mallory", workspaceId: "ws2" },
        { contactId: CONTACT, query: "Wile" },
      ),
    ).toMatchObject({ ok: false, status: 404 });
  });

  test("the agent's research on a contact or deal replaces the last and becomes the core", async () => {
    const ctx = await setup();
    const { memory, store } = ctx;
    const caller = { userId: "alice", workspaceId: "ws1" };

    await memory.agent.remember(caller, {
      kind: "agent_fact",
      dealId: DEAL,
      text: "Budget is 40k.",
    });

    expect(
      await memory.agent.research(caller, { dealId: DEAL, content: "Acme is buying rockets." }),
    ).toEqual({ ok: true, value: null });
    expect(
      await memory.agent.research(caller, { dealId: DEAL, content: "Acme needs rockets by May." }),
    ).toEqual({ ok: true, value: null });

    const deal = await run(memory.knowledge(alice, { dealId: DEAL }));

    expect(deal.sources.filter((source) => source.kind === "research")).toEqual([
      expect.objectContaining({ title: "Research: Acme rockets" }),
    ]);
    expect(deal.facts.map((fact) => fact.text).toSorted()).toEqual([
      "Acme needs rockets by May.",
      "Budget is 40k.",
    ]);

    const graph = await drawn(ctx, { dealId: DEAL }, "Acme rockets");

    expect(graph.documents[0]).toMatchObject({ title: "Acme rockets", documentType: "deal" });
    expect(graph.documents[0]?.memories.map((fact) => fact.memory)).toEqual([
      "Acme needs rockets by May.",
    ]);
    expect(store.namespaces()).not.toContain(ns("ws1"));
  });

  test("research is refused on a company, in another workspace, or when empty", async () => {
    const { memory } = await setup();

    expect(
      await memory.agent.research(
        { userId: "alice", workspaceId: "ws1" },
        { companyId: ACME, content: "Acme makes anvils." },
      ),
    ).toMatchObject({ ok: false, status: 400 });
    expect(
      await memory.agent.research(
        { userId: "mallory", workspaceId: "ws2" },
        { contactId: CONTACT, content: "Wile runs procurement." },
      ),
    ).toMatchObject({ ok: false, status: 404 });
    expect(
      await memory.agent.research(
        { userId: "alice", workspaceId: "ws1" },
        { contactId: CONTACT, content: "  " },
      ),
    ).toMatchObject({ ok: false, status: 400 });
  });

  test("contact and deal memories are copied too", async () => {
    const ctx = await setup();

    await run(ctx.memory.addNote(alice, { contactId: CONTACT, text: "Wile prefers email." }));
    await run(ctx.memory.addNote(alice, { dealId: DEAL, text: "Budget is 10k." }));
    await drain(ctx);

    expect(
      ctx.copy
        .rows()
        .map((row) => [row.companyId, row.contactId, row.dealId, row.text])
        .toSorted(),
    ).toEqual([
      [null, null, DEAL, "Budget is 10k."],
      [null, CONTACT, null, "Wile prefers email."],
    ]);
  });
});

describe("the memory copy (ADR 0037)", () => {
  const caller = { userId: "alice", workspaceId: "ws1" };

  type Setup = Awaited<ReturnType<typeof setup>>;

  type Owner = { companyId: string | null; contactId: string | null; dealId: string | null };

  const workspace: Owner = { companyId: null, contactId: null, dealId: null };
  const company: Owner = { companyId: ACME, contactId: null, dealId: null };
  const contact: Owner = { companyId: null, contactId: CONTACT, dealId: null };
  const deal: Owner = { companyId: null, contactId: null, dealId: DEAL };

  const target = (owner: Owner) => ({
    companyId: owner.companyId ?? undefined,
    contactId: owner.contactId ?? undefined,
    dealId: owner.dealId ?? undefined,
  });

  const subject = (owner: Owner) => subjectOf(target(owner)) ?? { type: "workspace" as const };

  const spaceOf = (owner: Owner) => memoryNamespace("test", "ws1", subject(owner));

  const freshKey = (owner: Owner) => `memory:fresh:${spaceOf(owner)}`;

  /** A note in the owner's memory, copied; the queue is then empty. */
  async function seeded(ctx: Setup, owner: Owner, text = "Seed fact.") {
    await run(ctx.memory.addNote(alice, { ...target(owner), text }));
    await drain(ctx);

    const [source] = await ctx.store.graph(spaceOf(owner), 10);

    return { sourceId: source?.sourceId ?? "", factId: source?.facts[0]?.id ?? "" };
  }

  /** Runs a job the way the worker does, moving the clock on by each delay, until it is done. */
  async function follow(ctx: Setup, job: MemoryCopyJob, delays: number[] = []): Promise<number[]> {
    const again = await ctx.memory.copy(job);

    if (!again) return delays;

    await ctx.clock.advance(again.delayMs);

    return follow(ctx, again.job, [...delays, again.delayMs]);
  }

  const writers: readonly {
    writer: string;
    owner: Owner;
    write: (ctx: Setup, seed: { sourceId: string; factId: string }) => Promise<void>;
  }[] = [
    {
      writer: "a note on the workspace",
      owner: workspace,
      write: (ctx) => run(ctx.memory.addNote(alice, { text: "Our CFO is Dana." })),
    },
    {
      writer: "a note on a company",
      owner: company,
      write: (ctx) => run(ctx.memory.addNote(alice, { companyId: ACME, text: "Uses Postgres." })),
    },
    {
      writer: "a note on a contact",
      owner: contact,
      write: (ctx) => run(ctx.memory.addNote(alice, { contactId: CONTACT, text: "Likes email." })),
    },
    {
      writer: "a note on a deal",
      owner: deal,
      write: (ctx) => run(ctx.memory.addNote(alice, { dealId: DEAL, text: "Closes in May." })),
    },
    {
      writer: "the workspace's website research",
      owner: workspace,
      write: (ctx) => ctx.memory.researchWorkspace("ws1"),
    },
    {
      writer: "a company's website research",
      owner: company,
      write: (ctx) => ctx.memory.researchCompany("ws1", ACME),
    },
    {
      writer: "the agent remembering",
      owner: company,
      write: async (ctx) => {
        expect(
          await ctx.memory.agent.remember(caller, {
            kind: "agent_fact",
            companyId: ACME,
            text: "Renews in March.",
          }),
        ).toMatchObject({ ok: true });
      },
    },
    {
      writer: "the agent's research",
      owner: contact,
      write: async (ctx) => {
        expect(
          await ctx.memory.agent.research(caller, {
            contactId: CONTACT,
            content: "Runs procurement.",
          }),
        ).toMatchObject({ ok: true });
      },
    },
    {
      writer: "a member forgetting a fact",
      owner: deal,
      write: (ctx, seed) => run(ctx.memory.forget(alice, { dealId: DEAL, factId: seed.factId })),
    },
    {
      writer: "the agent forgetting a fact",
      owner: company,
      write: async (ctx, seed) => {
        expect(
          await ctx.memory.agent.forget(caller, { companyId: ACME, factId: seed.factId }),
        ).toMatchObject({ ok: true });
      },
    },
    {
      writer: "deleting a source",
      owner: contact,
      write: (ctx, seed) =>
        run(ctx.memory.deleteSource(alice, { contactId: CONTACT, id: seed.sourceId })),
    },
  ];

  test.each(writers)("$writer queues a copy of that memory", async ({ owner, write }) => {
    const ctx = await setup();
    const seed = await seeded(ctx, owner);

    await write(ctx, seed);

    expect(ctx.queue.queued()).toEqual([
      {
        job: {
          namespace: spaceOf(owner),
          workspaceId: "ws1",
          ...owner,
          follows: 0,
          since: null,
        },
        delayMs: 0,
      },
    ]);
  });

  test("removing a company queues nothing: its rows go with it", async () => {
    const ctx = await setup();

    await seeded(ctx, company);
    await ctx.memory.companyRemoved("ws1", ACME);

    expect(ctx.queue.queued()).toEqual([]);
  });

  test("a copy writes each memory's sources and facts; research sources never collide", async () => {
    const ctx = await setup();

    await ctx.memory.researchWorkspace("ws1");
    await ctx.memory.researchCompany("ws1", ACME);
    await ctx.memory.agent.research(caller, { contactId: CONTACT, content: "Runs procurement." });
    await ctx.memory.agent.research(caller, { dealId: DEAL, content: "Needs rockets by May." });
    await drain(ctx);

    const sources = ctx.copy.sources();

    expect(sources.map((source) => source.id).toSorted()).toEqual(
      [
        copiedSourceId("ws1", "website-branding"),
        copiedSourceId(ACME, "website-branding"),
        copiedSourceId("ws1", RESEARCH_SOURCE),
        copiedSourceId(ACME, RESEARCH_SOURCE),
        copiedSourceId(CONTACT, RESEARCH_SOURCE),
        copiedSourceId(DEAL, RESEARCH_SOURCE),
      ].toSorted(),
    );
    expect(sources.every((source) => source.status === "done")).toBe(true);

    const facts = ctx.copy.rows();

    expect(facts.map((fact) => fact.text)).toContain("Needs rockets by May.");

    // Every fact sits in its own memory, under a source of that memory.
    for (const fact of facts) {
      const source = sources.find((each) => each.id === fact.sourceId);

      expect(source).toMatchObject({
        companyId: fact.companyId,
        contactId: fact.contactId,
        dealId: fact.dealId,
      });
    }
  });

  test("forgetting a fact flags it in the copy at once, and the copy keeps it", async () => {
    const ctx = await setup();

    await seeded(ctx, company, "Uses Postgres.\nBudget is 10k.");

    const postgres = ctx.copy.rows().find((row) => row.text === "Uses Postgres.");

    await run(ctx.memory.forget(alice, { companyId: ACME, factId: postgres?.id ?? "" }));

    const flagged = () =>
      ctx.copy
        .rows()
        .map((row) => [row.text, row.isForgotten])
        .toSorted();

    expect(flagged()).toEqual([
      ["Budget is 10k.", false],
      ["Uses Postgres.", true],
    ]);

    await drain(ctx);

    expect(flagged()).toEqual([
      ["Budget is 10k.", false],
      ["Uses Postgres.", true],
    ]);
  });

  test("a fact is flagged by the next copy when flagging it at once fails", async () => {
    const ctx = await setup({ forgetDown: true });
    const seed = await seeded(ctx, company);

    const forgot = await runExit(
      ctx.memory.forget(alice, { companyId: ACME, factId: seed.factId }),
    );

    const forgotten = () => ctx.copy.rows().find((row) => row.id === seed.factId)?.isForgotten;

    expect(Exit.isFailure(forgot)).toBe(true);
    expect(forgotten()).toBe(false);

    await drain(ctx);

    expect(forgotten()).toBe(true);
  });

  test("deleting a source drops it and its facts from the copy at once", async () => {
    const ctx = await setup();
    const first = await seeded(ctx, deal, "Closes in May.");

    await seeded(ctx, deal, "Budget is 10k.");

    expect(ctx.copy.sources()).toHaveLength(2);

    await run(ctx.memory.deleteSource(alice, { dealId: DEAL, id: first.sourceId }));

    expect(ctx.copy.sources()).toHaveLength(1);
    expect(ctx.copy.rows().map((row) => row.text)).toEqual(["Budget is 10k."]);
  });

  test("a source still being read is copied again with backoff, for ten minutes", async () => {
    const ctx = await setup();

    await run(ctx.memory.addNote(alice, { companyId: ACME, text: "Uses Postgres." }));

    const [queued] = ctx.queue.take();
    const [source] = await ctx.store.graph(spaceOf(company), 10);

    ctx.store.markProcessing(spaceOf(company), source?.sourceId ?? "");

    const delays = await follow(ctx, queued!.job);
    const total = delays.reduce((sum, delay) => sum + delay, 0);

    expect(delays.slice(0, 5)).toEqual([4000, 8000, 15_000, 30_000, 30_000]);
    expect(delays.slice(3).every((delay) => delay === 30_000)).toBe(true);
    expect(total).toBeGreaterThanOrEqual(FOLLOW_FOR_MS);
    expect(total - 30_000).toBeLessThan(FOLLOW_FOR_MS);
    expect(ctx.copy.sources()[0]?.status).toBe("processing");
    expect(await ctx.kv.get(freshKey(company))).toBeNull();
  });

  test("once the source is read, the copy shows it done and is fresh", async () => {
    const ctx = await setup();

    await run(ctx.memory.addNote(alice, { contactId: CONTACT, text: "Likes email." }));

    const [queued] = ctx.queue.take();
    const [source] = await ctx.store.graph(spaceOf(contact), 10);

    ctx.store.markProcessing(spaceOf(contact), source?.sourceId ?? "");

    const again = await ctx.memory.copy(queued!.job);

    expect(again?.delayMs).toBe(4000);
    expect(ctx.copy.sources()[0]?.status).toBe("processing");

    ctx.store.settle(spaceOf(contact), source?.sourceId ?? "");

    expect(await ctx.memory.copy(again!.job)).toBeNull();
    expect(ctx.copy.sources()[0]?.status).toBe("done");
    expect(await ctx.kv.get(freshKey(contact))).toBe("1");
  });

  test("a write while a copy reads the store wins: the copy writes nothing and reads again", async () => {
    const ctx = await setup();

    await run(ctx.memory.addNote(alice, { companyId: ACME, text: "Seed fact." }));

    const [queued] = ctx.queue.take();
    const release = ctx.calls.hold("graph");
    const racing = ctx.memory.copy(queued!.job);

    await eventually(() => ctx.calls.calls("graph") === 1);
    await run(ctx.memory.addNote(alice, { companyId: ACME, text: "Uses Postgres." }));
    release();

    expect(await racing).toEqual({ job: queued!.job, delayMs: RACE_DELAY_MS });
    expect(ctx.copy.writes()).toBe(0);
    expect(await ctx.kv.get(freshKey(company))).toBeNull();

    await drain(ctx);

    expect(
      ctx.copy
        .rows()
        .map((row) => row.text)
        .toSorted(),
    ).toEqual(["Seed fact.", "Uses Postgres."]);
    expect(await ctx.kv.get(freshKey(company))).toBe("1");
  });

  test("a fresh copy is not queued again until a write or fifteen minutes", async () => {
    const ctx = await setup();

    await seeded(ctx, workspace);
    await run(ctx.memory.knowledge(alice, {}));
    await Bun.sleep(5);

    expect(ctx.queue.queued()).toEqual([]);

    await ctx.clock.advance(15 * 60 * 1000 + 1);
    await run(ctx.memory.knowledge(alice, {}));
    await eventually(() => ctx.queue.queued().length === 1);
  });

  test("refresh queues the workspace's stale memories; a non-member is refused", async () => {
    const ctx = await setup();

    await seeded(ctx, workspace);
    await seeded(ctx, company);
    await run(ctx.memory.refresh(alice));
    await eventually(() => ctx.queue.queued().length === 1);

    expect(ctx.queue.queued()[0]?.job.namespace).toBe(ns("ws1", BETA));

    const outsider = await run(
      Effect.flip(ctx.memory.refresh({ userId: "mallory", activeWorkspaceId: "ws1" })),
    );

    expect(outsider).toBeInstanceOf(NoActiveWorkspace);
  });

  test("refresh reads every memory's freshness in one Kv call", async () => {
    const inner = createMemoryKv();
    const reads: string[][] = [];

    const kv: BatchKv = {
      ...inner,
      get: (key) => {
        reads.push([key]);

        return inner.get(key);
      },
      getMany: (keys) => {
        reads.push([...keys]);

        return inner.getMany(keys);
      },
    };

    const ctx = await setup({ kv });

    await seeded(ctx, workspace);
    await seeded(ctx, company);
    reads.length = 0;
    await ctx.kv.delete(freshKey(company));
    await run(ctx.memory.refresh(alice));
    await eventually(() => ctx.queue.queued().length === 2);

    const fresh = reads.filter((keys) => keys.some((key) => key.startsWith("memory:fresh:")));

    expect(fresh).toHaveLength(1);
    expect(fresh[0]).toContain(freshKey(company));
    expect(ctx.queue.queued().map(({ job }) => job.namespace)).toEqual([
      spaceOf(company),
      ns("ws1", BETA),
    ]);
  });

  test("refresh queues a contact whose copy still shows a source processing", async () => {
    const ctx = await setup();

    await seeded(ctx, workspace);
    await seeded(ctx, company);
    await seeded(ctx, deal);

    const { sourceId } = await seeded(ctx, contact);

    // The contact's source went back to processing and its job gave up following it. The deal is
    // stale too, but settled: contacts and deals are refreshed only while unsettled.
    ctx.store.markProcessing(spaceOf(contact), sourceId);
    await ctx.kv.delete(freshKey(contact));
    await ctx.kv.delete(freshKey(deal));
    await follow(ctx, {
      namespace: spaceOf(contact),
      workspaceId: "ws1",
      ...contact,
      follows: 0,
      since: null,
    });

    expect(ctx.copy.sources().find((row) => row.contactId === CONTACT)?.status).toBe("processing");

    await run(ctx.memory.refresh(alice));
    await eventually(() => ctx.queue.queued().length > 0);

    expect(ctx.queue.queued().map(({ job }) => job.namespace)).toContain(spaceOf(contact));
    expect(ctx.queue.queued().map(({ job }) => job.namespace)).not.toContain(spaceOf(deal));
  });

  test("a failed copy tries again, unless its record is gone", async () => {
    const ctx = await setup({ mirrorDown: true });

    await run(ctx.memory.addNote(alice, { companyId: ACME, text: "Uses Postgres." }));

    const [queued] = ctx.queue.take();

    expect((await ctx.memory.copy(queued!.job))?.delayMs).toBe(4000);

    const gone: MemoryCopyJob = {
      ...queued!.job,
      namespace: memoryNamespace("test", "ws1", { type: "contact", contactId: ARCHIVED }),
      companyId: null,
      contactId: ARCHIVED,
    };

    expect(await ctx.memory.copy(gone)).toBeNull();
  });

  test("with the Kv down, a copy still writes its rows", async () => {
    const ctx = await setup({ kv: downKv });

    await seeded(ctx, contact, "Likes email.");

    expect(ctx.copy.rows().map((row) => row.text)).toEqual(["Likes email."]);
  });

  test("the backfill queues every live memory with no rows, a few at a time per workspace", async () => {
    const ctx = await setup();

    expect(await ctx.memory.backfill()).toBe(6);

    expect(
      ctx.queue.queued().map(({ job, delayMs }) => [job.namespace, job.workspaceId, delayMs]),
    ).toEqual([
      [spaceOf(workspace), "ws1", 0],
      [spaceOf(company), "ws1", 0],
      [ns("ws1", BETA), "ws1", 0],
      [spaceOf(contact), "ws1", 0],
      [spaceOf(deal), "ws1", 10_000],
      [ns("ws2"), "ws2", 0],
    ]);
  });

  test("the backfill skips memories with rows, and a rerun queues nothing", async () => {
    const ctx = await setup();

    await seeded(ctx, company);
    await seeded(ctx, contact);

    expect(await ctx.memory.backfill()).toBe(4);
    expect(ctx.queue.queued().map(({ job }) => job.namespace)).not.toContain(spaceOf(company));

    await drain(ctx);

    const added = ctx.queue.added();

    expect(await ctx.memory.backfill()).toBe(0);
    expect(ctx.queue.added()).toBe(added);
    expect(await ctx.kv.get(BACKFILL_KEY)).not.toBeNull();
  });

  test("with memory off, the backfill queues nothing", async () => {
    const ctx = await setup({ store: false });

    expect(await ctx.memory.backfill()).toBe(0);
    expect(ctx.queue.queued()).toEqual([]);
  });
});

describe("cached knowledge reads", () => {
  const caller = { userId: "alice", workspaceId: "ws1" };

  type Setup = Awaited<ReturnType<typeof setup>>;

  const reads = [
    {
      read: "knowledge",
      method: "profile",
      run: (ctx: Setup, target: Target) => run(ctx.memory.knowledge(alice, target)),
    },
    {
      read: "the agent's knowledge",
      method: "profile",
      run: async (ctx: Setup, target: Target) => {
        const result = await ctx.memory.agent.knowledge(caller, target);

        if (!result.ok) throw new Error(result.message);

        return result.value;
      },
    },
  ] as const;

  /** The first fact and source of a record's memory, read from the store itself. */
  async function seeded(ctx: Setup, target: Target) {
    await run(ctx.memory.addNote(alice, { ...target, text: "Seed fact." }));

    const subject = target.dealId
      ? { type: "deal" as const, dealId: target.dealId }
      : { type: "company" as const, companyId: target.companyId ?? "" };

    const space = memoryNamespace("test", "ws1", subject);
    const [source] = await ctx.store.graph(space, 10);

    return { space, sourceId: source?.sourceId ?? "", factId: source?.facts[0]?.id ?? "" };
  }

  const writers: readonly {
    writer: string;
    target: Target;
    write: (ctx: Setup, seed: { sourceId: string; factId: string }) => Promise<void>;
  }[] = [
    {
      writer: "a member's note",
      target: { companyId: ACME },
      write: async (ctx) => {
        await run(ctx.memory.addNote(alice, { companyId: ACME, text: "Uses Postgres." }));
      },
    },
    {
      writer: "a member forgetting a fact",
      target: { companyId: ACME },
      write: async (ctx, seed) => {
        await run(ctx.memory.forget(alice, { companyId: ACME, factId: seed.factId }));
      },
    },
    {
      writer: "the agent remembering",
      target: { companyId: ACME },
      write: async (ctx) => {
        await ctx.memory.agent.remember(caller, {
          kind: "agent_fact",
          companyId: ACME,
          text: "Renews in March.",
        });
      },
    },
    {
      writer: "the agent remembering a correction",
      target: { companyId: ACME },
      write: async (ctx, seed) => {
        await ctx.memory.agent.remember(caller, {
          kind: "agent_fact",
          companyId: ACME,
          text: "Renews in May.",
          replaces: seed.factId,
        });
      },
    },
    {
      writer: "the agent forgetting a fact",
      target: { companyId: ACME },
      write: async (ctx, seed) => {
        await ctx.memory.agent.forget(caller, { companyId: ACME, factId: seed.factId });
      },
    },
    {
      writer: "the agent's research",
      target: { dealId: DEAL },
      write: async (ctx) => {
        await ctx.memory.agent.research(caller, { dealId: DEAL, content: "Needs rockets." });
      },
    },
    {
      writer: "deleting a source",
      target: { companyId: ACME },
      write: async (ctx, seed) => {
        await run(ctx.memory.deleteSource(alice, { companyId: ACME, id: seed.sourceId }));
      },
    },
    {
      writer: "website research",
      target: { companyId: ACME },
      write: async (ctx) => {
        await ctx.memory.researchCompany("ws1", ACME);
      },
    },
    {
      writer: "removing the company",
      target: { companyId: ACME },
      write: async (ctx) => {
        await ctx.memory.companyRemoved("ws1", ACME);
      },
    },
  ];

  describe.each(reads)("$read", ({ run: read, method }) => {
    test.each(writers)("is read once, then again after $writer", async ({ target, write }) => {
      const ctx = await setup();
      const seed = await seeded(ctx, target);
      const before = await read(ctx, target);

      expect(await read(ctx, target)).toEqual(before);
      expect(ctx.calls.calls(method)).toBe(1);

      await write(ctx, seed);

      const after = await read(ctx, target);

      expect(ctx.calls.calls(method)).toBe(2);
      expect(after).not.toEqual(before);
    });
  });

  test.each(reads)("$read is not cached while a source is still being read", async (read) => {
    const ctx = await setup();
    const seed = await seeded(ctx, { companyId: ACME });

    ctx.store.markProcessing(seed.space, seed.sourceId);

    await read.run(ctx, { companyId: ACME });
    await read.run(ctx, { companyId: ACME });

    expect(ctx.calls.calls(read.method)).toBe(2);

    ctx.store.settle(seed.space, seed.sourceId);

    await read.run(ctx, { companyId: ACME });
    await read.run(ctx, { companyId: ACME });

    expect(ctx.calls.calls(read.method)).toBe(3);
  });

  test.each(reads)(
    "an older cached $read is served at once and reloaded once behind it",
    async (read) => {
      const ctx = await setup();
      const seed = await seeded(ctx, { companyId: ACME });

      const before = await read.run(ctx, { companyId: ACME });

      // Written behind the service's back: only a reload finds it.
      await ctx.store.putSource(seed.space, {
        sourceId: "outside",
        workspaceId: "ws1",
        kind: "member_note",
        title: "Outside",
        content: "Found on reload.",
        supportingContext: "",
      });
      await ctx.clock.advance(61_000);

      const release = ctx.calls.hold(read.method);

      expect(await read.run(ctx, { companyId: ACME })).toEqual(before);
      expect(await read.run(ctx, { companyId: ACME })).toEqual(before);
      expect(ctx.calls.calls(read.method)).toBe(2);

      release();
      await Bun.sleep(5);

      expect(JSON.stringify(await read.run(ctx, { companyId: ACME }))).toContain(
        "Found on reload.",
      );
      expect(ctx.calls.calls(read.method)).toBe(2);
    },
  );

  test.each(reads)("$read is loaded again after an hour", async (read) => {
    const ctx = await setup();

    await seeded(ctx, { companyId: ACME });
    await read.run(ctx, { companyId: ACME });
    await ctx.clock.advance(60 * 60 * 1000 + 1);
    await read.run(ctx, { companyId: ACME });

    expect(ctx.calls.calls(read.method)).toBe(2);
  });

  test.each(reads)("a $read load that races a write is not kept", async (read) => {
    const ctx = await setup();

    await seeded(ctx, { companyId: ACME });

    const release = ctx.calls.hold(read.method);
    const racing = read.run(ctx, { companyId: ACME });

    await eventually(() => ctx.calls.calls(read.method) === 1);
    await run(ctx.memory.addNote(alice, { companyId: ACME, text: "Uses Postgres." }));
    release();

    expect(JSON.stringify(await racing)).not.toContain("Uses Postgres.");
    expect(JSON.stringify(await read.run(ctx, { companyId: ACME }))).toContain("Uses Postgres.");
    expect(ctx.calls.calls(read.method)).toBe(2);

    await read.run(ctx, { companyId: ACME });

    expect(ctx.calls.calls(read.method)).toBe(2);
  });

  test("workspaces never share cached knowledge", async () => {
    const ctx = await setup();
    const mallory = { userId: "mallory", activeWorkspaceId: "ws2" };
    const read = (actor: typeof alice) => run(ctx.memory.knowledge(actor, {}));

    await run(ctx.memory.addNote(alice, { text: "Roadrunner fact." }));
    await run(ctx.memory.addNote(mallory, { text: "Other fact." }));

    const own = JSON.stringify(await read(alice));
    const other = JSON.stringify(await read(mallory));

    expect(own).toContain("Roadrunner fact.");
    expect(own).not.toContain("Other fact.");
    expect(other).toContain("Other fact.");
    expect(other).not.toContain("Roadrunner fact.");
    expect(ctx.calls.calls("profile")).toBe(2);
  });

  test("with the Kv down, reads come from the store", async () => {
    const ctx = await setup({ kv: downKv });

    await run(ctx.memory.addNote(alice, { text: "We close deals in Q4." }));

    const first = await run(ctx.memory.knowledge(alice, {}));
    const second = await run(ctx.memory.knowledge(alice, {}));

    expect(second).toEqual(first);
    expect(first.facts.map((fact) => fact.text)).toEqual(["We close deals in Q4."]);
    expect(ctx.calls.calls("profile")).toBe(2);
  });
});
