import { describe, expect, test } from "bun:test";
import {
  Invalid,
  MEMORY_CORE_ID,
  NoActiveWorkspace,
  NotFound,
  UpstreamUnavailable,
} from "@crm/core/api";
import type { BrandResearch } from "@crm/core/brand";
import { type MemoryStore, memoryNamespace } from "@crm/memory";
import { createInMemoryStore } from "@crm/memory/testing";
import { createMemoryKv, type Kv } from "@crm/core/kv";
import { Effect, Exit } from "effect";
import { makeMemory, toMemoryGraph } from "./Memory.ts";
import { createMemoryDirectory } from "./memory-directory-memory.ts";
import { createMemoryFactMirror } from "./memory-mirror-memory.ts";

const START = Date.parse("2026-11-26T12:00:00Z");

const now = () => new Date(START);

const CONTACT = "ctc_wile00000000000000000000";

const DEAL = "del_rockets00000000000000000";

const acme: BrandResearch = {
  domain: "acme.test",
  name: "Acme",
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

/** A Kv that is down: every call fails. */
const downKv: Kv = {
  get: () => Promise.reject(new Error("down")),
  set: () => Promise.reject(new Error("down")),
  take: () => Promise.reject(new Error("down")),
  increment: () => Promise.reject(new Error("down")),
  delete: () => Promise.reject(new Error("down")),
};

function setup(options: { store?: boolean; kv?: Kv; mirrorDown?: boolean } = {}) {
  let time = START;
  const clock = { now: () => new Date(time), advance: (ms: number) => (time += ms) };
  const store = createInMemoryStore({ now });
  const calls = counting(store);
  const researched: string[] = [];
  const copy = createMemoryFactMirror();
  const kv = options.kv ?? createMemoryKv(() => time);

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

  const memory = makeMemory({
    store: options.store === false ? null : calls.counted,
    mirror: options.mirrorDown
      ? { ...copy.mirror, remove: () => Promise.reject(new Error("down")) }
      : copy.mirror,
    kv,
    researcher: {
      research: async (website) => {
        researched.push(website);

        return website.includes("acme") ? acme : null;
      },
    },
    directory: createMemoryDirectory({
      members: ["ws1:alice", "ws2:mallory"],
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
    }),
    prefix: "test",
    now: clock.now,
    log: () => {},
  });

  return { memory, store, researched, copy, kv, calls, clock, companies };
}

const alice = { userId: "alice", activeWorkspaceId: "ws1" };

const ACME = "com_acme00000000000000000000";

/** Copies run off the request path: wait (a bounded number of ticks) until `done` holds. */
async function eventually(done: () => boolean, ticks = 50): Promise<void> {
  if (done() || ticks === 0) {
    expect(done()).toBe(true);

    return;
  }

  await Bun.sleep(1);
  await eventually(done, ticks - 1);
}

describe("website research", () => {
  test("a new workspace's website becomes one research source in its memory", async () => {
    const { memory, store } = setup();

    await memory.researchWorkspace("ws1");
    await memory.researchWorkspace("ws1");

    const sources = store.sources(ns("ws1"));

    expect(sources).toHaveLength(1);
    expect(sources[0]?.kind).toBe("website_research");
    expect(sources[0]?.content).toContain("Acme sells rockets to coyotes.");
    expect(sources[0]?.content).toContain("retrieved on 2026-11-26");
    expect(store.context(ns("ws1"))).toContain("Roadrunner Inc");
  });

  test("a company is researched into its own namespace, only when it has a domain", async () => {
    const { memory, store, researched } = setup();

    await memory.researchCompany("ws1", "com_acme00000000000000000000");
    await memory.researchCompany("ws1", "com_beta00000000000000000000");

    expect(researched).toEqual(["acme.test"]);
    expect(store.sources(ns("ws1", "com_acme00000000000000000000"))).toHaveLength(1);
    expect(store.context(ns("ws1", "com_acme00000000000000000000"))).toContain(
      "that Roadrunner Inc tracks",
    );
  });

  test("nothing is written when research finds nothing", async () => {
    const { memory, store } = setup();

    await memory.researchWorkspace("ws2");

    expect(store.namespaces()).toEqual([]);
  });
});

describe("members", () => {
  test("read notes and research, and forget a fact", async () => {
    const { memory } = setup();

    await memory.researchWorkspace("ws1");
    await Effect.runPromise(memory.addNote(alice, { text: "We close deals in Q4." }));

    const knowledge = await Effect.runPromise(memory.knowledge(alice, {}));

    expect(knowledge.enabled).toBe(true);
    expect(knowledge.facts.map((fact) => fact.text)).toContain("We close deals in Q4.");
    expect(knowledge.sources.map((source) => source.title)).toContain("Note from Alice");
    expect(knowledge.profile.map((fact) => fact.text)).toContain(
      "Description: Acme sells rockets to coyotes.",
    );

    const fact = knowledge.facts.find((entry) => entry.text === "We close deals in Q4.");

    await Effect.runPromise(memory.forget(alice, { factId: fact?.id ?? "" }));

    const after = await Effect.runPromise(memory.knowledge(alice, {}));

    expect(after.facts.map((entry) => entry.text)).not.toContain("We close deals in Q4.");
  });

  test("can't read another workspace or a company outside their own", async () => {
    const { memory } = setup();

    const outsider = await Effect.runPromise(
      Effect.flip(memory.knowledge({ userId: "mallory", activeWorkspaceId: "ws1" }, {})),
    );

    expect(outsider).toBeInstanceOf(NoActiveWorkspace);

    const foreign = await Effect.runPromise(
      Effect.flip(memory.knowledge(alice, { companyId: "com_other0000000000000000000" })),
    );

    expect(foreign).toBeInstanceOf(NotFound);

    const note = await Effect.runPromise(
      Effect.flip(
        memory.addNote(alice, { companyId: "com_other0000000000000000000", text: "Mine now" }),
      ),
    );

    expect(note).toBeInstanceOf(NotFound);
  });

  test("an empty note is refused", async () => {
    const { memory } = setup();

    const error = await Effect.runPromise(Effect.flip(memory.addNote(alice, { text: "  " })));

    expect(error).toBeInstanceOf(Invalid);
  });

  test("with memory off, reads are empty and writes say why", async () => {
    const { memory } = setup({ store: false });

    expect(await Effect.runPromise(memory.knowledge(alice, {}))).toEqual({
      enabled: false,
      profile: [],
      facts: [],
      sources: [],
    });

    const error = await Effect.runPromise(Effect.flip(memory.addNote(alice, { text: "Hi" })));

    expect(error).toBeInstanceOf(UpstreamUnavailable);
  });
});

describe("the agent", () => {
  const caller = { userId: "alice", workspaceId: "ws1" };

  test("recalls the workspace and the companies a message names, nothing from elsewhere", async () => {
    const { memory } = setup();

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
    const { memory } = setup();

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

    const knowledge = await Effect.runPromise(
      memory.knowledge(alice, { companyId: "com_acme00000000000000000000" }),
    );

    expect(knowledge.facts.map((fact) => fact.text)).toEqual(["Acme's champion is now Road."]);
  });

  test("a non-member or a foreign company is refused", async () => {
    const { memory } = setup();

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
    const { memory, store } = setup();

    await memory.agent.remember(caller, {
      kind: "agent_fact",
      companyId: "com_acme00000000000000000000",
      text: "x",
    });
    await memory.companyRemoved("ws1", "com_acme00000000000000000000");

    expect(store.namespaces()).not.toContain(ns("ws1", "com_acme00000000000000000000"));
  });
});

const graphFact = (id: string) => ({
  id,
  text: `Fact ${id}`,
  isStatic: false,
  isInference: false,
  isLatest: true,
  isForgotten: false,
  version: 1,
  createdAt: "2026-11-02T00:00:00Z",
  updatedAt: "2026-11-02T00:00:00Z",
});

const graphSource = (sourceId: string, facts: ReturnType<typeof graphFact>[]) => ({
  sourceId,
  kind: "member_note" as const,
  title: sourceId,
  summary: null,
  status: "done" as const,
  createdAt: sourceId === "research" ? "2026-11-01T00:00:00Z" : "2026-11-03T00:00:00Z",
  updatedAt: "2026-11-03T00:00:00Z",
  facts,
});

describe("the memory graph", () => {
  test("draws each source with its facts, and search points back at the source", async () => {
    const { memory } = setup();

    await memory.researchWorkspace("ws1");
    await Effect.runPromise(memory.addNote(alice, { text: "We close deals in Q4." }));

    const graph = await Effect.runPromise(memory.graph(alice, {}));

    expect(graph.documents.map((document) => document.documentType).toSorted()).toEqual([
      "member_note",
      "workspace",
    ]);
    expect(graph.totals.sources).toBe(2);

    const note = graph.documents.find((document) => document.documentType === "member_note");

    expect(note?.memories.map((fact) => fact.memory)).toEqual(["We close deals in Q4."]);

    const hits = await Effect.runPromise(memory.search(alice, { q: "close deals Q4" }));

    expect(hits[0]?.sourceId).toBe(note?.id);
  });

  test("puts the record's website research at the centre, with every other source linked to it", () => {
    const graph = toMemoryGraph(
      "ns",
      [
        graphSource("note", [graphFact("f3")]),
        graphSource("website-research", [graphFact("f1"), graphFact("f2")]),
        graphSource("chat", []),
      ],
      { kind: "company", title: "Roo Capital" },
    );

    const [core, ...sources] = graph.documents;

    expect(graph.documents.map((document) => document.id)).not.toContain(MEMORY_CORE_ID);
    expect(core).toMatchObject({
      id: "website-research",
      title: "Roo Capital",
      documentType: "company",
    });
    expect(core?.memories.map((memory) => [memory.id, memory.memoryRelations])).toEqual([
      ["f1", { chat: "extends" }],
      ["f2", null],
    ]);
    expect(sources.map((document) => document.id)).toEqual(["note", "chat"]);
    expect(sources[0]?.memories[0]?.memoryRelations).toEqual({ "website-research": "derives" });
  });

  test("draws a core for the record until its research lands", async () => {
    const graph = toMemoryGraph(
      "ns",
      [
        graphSource("research", [graphFact("f1"), graphFact("f2")]),
        graphSource("note", [graphFact("f3")]),
        graphSource("chat", []),
      ],
      { kind: "workspace", title: "Roadrunner" },
    );

    const [core, ...sources] = graph.documents;

    expect(core).toMatchObject({
      id: MEMORY_CORE_ID,
      title: "Roadrunner",
      documentType: "workspace",
      createdAt: "2026-11-01T00:00:00Z",
      memories: [],
    });

    const relations = Object.fromEntries(
      sources.flatMap((document) =>
        document.memories.map((memory) => [memory.id, memory.memoryRelations]),
      ),
    );

    expect(relations).toEqual({
      f1: { [MEMORY_CORE_ID]: "derives", chat: "extends" },
      f2: null,
      f3: { [MEMORY_CORE_ID]: "derives" },
    });
    expect(graph.totals).toEqual({ sources: 3, facts: 3 });

    expect(toMemoryGraph("ns", [], { kind: "workspace", title: "Roadrunner" }).documents).toEqual(
      [],
    );
  });

  test.each(["contact", "deal"] as const)(
    "%s uses a stable saved source as its core until research arrives",
    (kind) => {
      const oldest = { ...graphSource("oldest", []), createdAt: "2026-11-01T00:00:00Z" };
      const note = graphSource("note", [graphFact("f1")]);
      const subject = { kind, title: "Acme record" };

      const graph = toMemoryGraph("ns", [note, oldest], subject);

      expect(graph.documents.map((document) => document.id)).toEqual(["oldest", "note"]);
      expect(graph.documents[0]).toMatchObject({ title: subject.title, documentType: kind });
      expect(graph.documents[1]?.memories[0]?.memoryRelations).toEqual({ oldest: "derives" });
      expect(graph.totals).toEqual({ sources: 2, facts: 1 });
      expect(toMemoryGraph("ns", [oldest, note], subject)).toEqual(graph);
      expect(toMemoryGraph("ns", [], subject)).toEqual({
        documents: [],
        totals: { sources: 0, facts: 0 },
      });

      const researched = toMemoryGraph(
        "ns",
        [note, oldest, graphSource("website-research", [])],
        subject,
      );

      expect(researched.documents.map((document) => document.id)).toEqual([
        "website-research",
        "note",
        "oldest",
      ]);
      expect(researched.documents[1]?.memories[0]?.memoryRelations).toEqual({
        "website-research": "derives",
        oldest: "extends",
      });
      expect(researched.totals).toEqual({ sources: 3, facts: 1 });
    },
  );

  test.each(["workspace", "company", "contact", "deal"] as const)(
    "%s research is the only core before any facts have been extracted",
    (kind) => {
      const graph = toMemoryGraph("ns", [graphSource("website-research", [])], {
        kind,
        title: "Acme record",
      });

      expect(graph.documents).toHaveLength(1);
      expect(graph.documents[0]).toMatchObject({
        id: "website-research",
        title: "Acme record",
        documentType: kind,
        memories: [],
      });
      expect(graph.totals).toEqual({ sources: 1, facts: 0 });
    },
  );

  test("is refused for a company outside the workspace", async () => {
    const { memory } = setup();

    const error = await Effect.runPromise(
      Effect.flip(memory.graph(alice, { companyId: "com_other0000000000000000000" })),
    );

    expect(error).toBeInstanceOf(NotFound);
  });
});

describe("a source", () => {
  test("opens with its text, and deleting it removes its facts", async () => {
    const { memory } = setup();

    await Effect.runPromise(memory.addNote(alice, { text: "We close deals in Q4." }));

    const note = (await Effect.runPromise(memory.graph(alice, {}))).documents.find(
      (document) => document.documentType === "member_note",
    );

    const source = await Effect.runPromise(memory.source(alice, { id: note?.id ?? "" }));

    expect(source.content).toBe("We close deals in Q4.");
    expect(source.kind).toBe("member_note");

    await Effect.runPromise(memory.deleteSource(alice, { id: source.id }));

    expect((await Effect.runPromise(memory.graph(alice, {}))).documents).toEqual([]);

    const missing = await Effect.runPromise(Effect.flip(memory.source(alice, { id: source.id })));

    expect(missing).toBeInstanceOf(NotFound);
  });
});

describe("contact and deal memory", () => {
  test.each([{ contactId: CONTACT }, { dealId: DEAL }])(
    "the agent reads saved record knowledge without needing a matching query: %j",
    async (target) => {
      const { memory } = setup();

      await Effect.runPromise(memory.addNote(alice, { ...target, text: "Prefers email." }));
      await Effect.runPromise(memory.addNote(alice, { text: "Workspace-only fact." }));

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
    const { memory } = setup({ store: false });

    expect(
      await memory.agent.knowledge({ userId: "alice", workspaceId: "ws1" }, { contactId: CONTACT }),
    ).toMatchObject({ ok: false, status: 502 });
  });

  test("a note on a contact or a deal stays in that record's own memory", async () => {
    const { memory, store } = setup();

    await Effect.runPromise(
      memory.addNote(alice, { contactId: CONTACT, text: "Wile prefers email." }),
    );
    await Effect.runPromise(memory.addNote(alice, { dealId: DEAL, text: "Budget is 40k." }));

    const contact = await Effect.runPromise(memory.knowledge(alice, { contactId: CONTACT }));
    const deal = await Effect.runPromise(memory.knowledge(alice, { dealId: DEAL }));
    const workspace = await Effect.runPromise(memory.knowledge(alice, {}));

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
    const { memory } = setup();

    await Effect.runPromise(memory.addNote(alice, { ...target, text: "Budget is 40k." }));

    const graph = await Effect.runPromise(memory.graph(alice, target));

    expect(graph.documents).toHaveLength(1);
    expect(graph.documents[0]).toMatchObject({
      title,
      documentType: kind,
    });
    expect(graph.documents[0]?.memories.map((fact) => fact.memory)).toEqual(["Budget is 40k."]);
    expect(
      await Effect.runPromise(
        memory.source(alice, { ...target, id: graph.documents[0]?.id ?? "" }),
      ),
    ).toMatchObject({ kind: "member_note", content: "Budget is 40k." });
  });

  test("an unknown record, or more than one record, is refused", async () => {
    const { memory } = setup();

    const missing = await Effect.runPromise(
      Effect.flip(memory.knowledge(alice, { contactId: "ctc_none00000000000000000000" })),
    );

    expect(missing).toBeInstanceOf(NotFound);

    const both = await Effect.runPromise(
      Effect.flip(memory.knowledge(alice, { contactId: CONTACT, dealId: DEAL })),
    );

    expect(both).toBeInstanceOf(Invalid);

    const research = await Effect.runPromise(
      Effect.flip(memory.research(alice, { contactId: CONTACT })),
    );

    expect(research).toBeInstanceOf(Invalid);
  });

  test("the agent remembers about a contact; another workspace can't reach it", async () => {
    const { memory } = setup();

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
    const { memory, store } = setup();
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

    const deal = await Effect.runPromise(memory.knowledge(alice, { dealId: DEAL }));

    expect(deal.sources.filter((source) => source.kind === "research")).toEqual([
      expect.objectContaining({ title: "Research: Acme rockets" }),
    ]);
    expect(deal.facts.map((fact) => fact.text).toSorted()).toEqual([
      "Acme needs rockets by May.",
      "Budget is 40k.",
    ]);

    const graph = await Effect.runPromise(memory.graph(alice, { dealId: DEAL }));

    expect(graph.documents[0]).toMatchObject({ title: "Acme rockets", documentType: "deal" });
    expect(graph.documents[0]?.memories.map((fact) => fact.memory)).toEqual([
      "Acme needs rockets by May.",
    ]);
    expect(store.namespaces()).not.toContain(ns("ws1"));
  });

  test("research is refused on a company, in another workspace, or when empty", async () => {
    const { memory } = setup();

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

  test("contact and deal facts are not copied for ⌘K", async () => {
    const { memory, copy } = setup();

    await Effect.runPromise(
      memory.addNote(alice, { contactId: CONTACT, text: "Wile prefers email." }),
    );
    await Effect.runPromise(memory.knowledge(alice, { contactId: CONTACT }));
    await Bun.sleep(5);

    expect(copy.rows()).toEqual([]);
  });
});

describe("the fact copy ⌘K searches", () => {
  test("reading a company's memory copies its facts, and a forgotten fact leaves at once", async () => {
    const { memory, copy } = setup();

    await Effect.runPromise(
      memory.addNote(alice, { companyId: ACME, text: "Uses Postgres.\nBudget is 10k." }),
    );
    await Effect.runPromise(memory.knowledge(alice, { companyId: ACME }));
    await eventually(() => copy.rows().length === 2);

    expect(
      copy
        .rows()
        .map((row) => [row.workspaceId, row.companyId, row.text])
        .toSorted(),
    ).toEqual([
      ["ws1", ACME, "Budget is 10k."],
      ["ws1", ACME, "Uses Postgres."],
    ]);

    const postgres = copy.rows().find((row) => row.text === "Uses Postgres.");

    await Effect.runPromise(memory.forget(alice, { companyId: ACME, factId: postgres?.id ?? "" }));

    expect(copy.rows().map((row) => row.text)).toEqual(["Budget is 10k."]);
  });

  test("a write makes the copy stale, so the next look copies the new facts", async () => {
    const { memory, copy } = setup();

    await Effect.runPromise(memory.addNote(alice, { text: "We close deals in Q4." }));
    await Effect.runPromise(memory.knowledge(alice, {}));
    await eventually(() => copy.rows().length === 1);

    await Effect.runPromise(memory.addNote(alice, { text: "Our CFO is Dana." }));
    await Effect.runPromise(memory.knowledge(alice, {}));
    await eventually(() => copy.rows().length === 2);

    expect(copy.rows().every((row) => row.companyId === null)).toBe(true);
  });

  test("a fresh copy is not read again until it goes stale", async () => {
    const { memory, copy, store } = setup();

    await Effect.runPromise(memory.addNote(alice, { text: "We close deals in Q4." }));
    await Effect.runPromise(memory.knowledge(alice, {}));
    await eventually(() => copy.rows().length === 1);

    // Written behind the service's back: nothing marks the copy stale.
    await store.putSource(ns("ws1"), {
      sourceId: "outside",
      workspaceId: "ws1",
      kind: "member_note",
      title: "Outside",
      content: "Not copied yet.",
      supportingContext: "",
    });
    await Effect.runPromise(memory.knowledge(alice, {}));
    await Bun.sleep(5);

    expect(copy.rows()).toHaveLength(1);
  });

  test("refresh copies the workspace's memories; a non-member is refused", async () => {
    const { memory, copy } = setup();

    await Effect.runPromise(memory.addNote(alice, { text: "We close deals in Q4." }));
    await Effect.runPromise(memory.addNote(alice, { companyId: ACME, text: "Uses Postgres." }));
    await Effect.runPromise(memory.refresh(alice));
    await eventually(() => copy.rows().length === 2);

    expect(
      copy
        .rows()
        .map((row) => row.companyId)
        .toSorted(),
    ).toEqual([ACME, null]);

    const outsider = await Effect.runPromise(
      Effect.flip(memory.refresh({ userId: "mallory", activeWorkspaceId: "ws1" })),
    );

    expect(outsider).toBeInstanceOf(NoActiveWorkspace);
  });
});

describe("cached graph and knowledge reads", () => {
  const caller = { userId: "alice", workspaceId: "ws1" };

  type Setup = ReturnType<typeof setup>;

  type Target = { companyId?: string; contactId?: string; dealId?: string };

  const reads = [
    {
      read: "graph",
      method: "graph",
      run: (ctx: Setup, target: Target) => Effect.runPromise(ctx.memory.graph(alice, target)),
    },
    {
      read: "knowledge",
      method: "profile",
      run: (ctx: Setup, target: Target) => Effect.runPromise(ctx.memory.knowledge(alice, target)),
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
    await Effect.runPromise(ctx.memory.addNote(alice, { ...target, text: "Seed fact." }));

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
        await Effect.runPromise(
          ctx.memory.addNote(alice, { companyId: ACME, text: "Uses Postgres." }),
        );
      },
    },
    {
      writer: "a member forgetting a fact",
      target: { companyId: ACME },
      write: async (ctx, seed) => {
        await Effect.runPromise(ctx.memory.forget(alice, { companyId: ACME, factId: seed.factId }));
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
        await Effect.runPromise(
          ctx.memory.deleteSource(alice, { companyId: ACME, id: seed.sourceId }),
        );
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

  describe.each(reads)("$read", ({ run, method }) => {
    test.each(writers)("is read once, then again after $writer", async ({ target, write }) => {
      const ctx = setup();
      const seed = await seeded(ctx, target);
      const before = await run(ctx, target);

      expect(await run(ctx, target)).toEqual(before);
      expect(ctx.calls.calls(method)).toBe(1);

      await write(ctx, seed);

      const after = await run(ctx, target);

      expect(ctx.calls.calls(method)).toBe(2);
      expect(after).not.toEqual(before);
    });
  });

  test("a forgotten fact shows as forgotten in the graph at once", async () => {
    const ctx = setup();
    const seed = await seeded(ctx, { companyId: ACME });

    await Effect.runPromise(ctx.memory.graph(alice, { companyId: ACME }));
    await Effect.runPromise(ctx.memory.forget(alice, { companyId: ACME, factId: seed.factId }));

    const graph = await Effect.runPromise(ctx.memory.graph(alice, { companyId: ACME }));

    const fact = graph.documents
      .flatMap((document) => document.memories)
      .find((memory) => memory.id === seed.factId);

    expect(fact?.isForgotten).toBe(true);
  });

  test("a forgotten fact shows as forgotten even when dropping it from the copy fails", async () => {
    const ctx = setup({ mirrorDown: true });
    const seed = await seeded(ctx, { companyId: ACME });

    await Effect.runPromise(ctx.memory.graph(alice, { companyId: ACME }));

    const forgot = await Effect.runPromiseExit(
      ctx.memory.forget(alice, { companyId: ACME, factId: seed.factId }),
    );

    expect(Exit.isFailure(forgot)).toBe(true);

    const graph = await Effect.runPromise(ctx.memory.graph(alice, { companyId: ACME }));

    const fact = graph.documents
      .flatMap((document) => document.memories)
      .find((memory) => memory.id === seed.factId);

    expect(fact?.isForgotten).toBe(true);
  });

  test.each(reads)("$read is not cached while a source is still being read", async (read) => {
    const ctx = setup();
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

  test("a renamed record's graph shows the new name from the cached sources", async () => {
    const ctx = setup();

    await seeded(ctx, { companyId: ACME });

    const before = await Effect.runPromise(ctx.memory.graph(alice, { companyId: ACME }));

    ctx.companies[0] = { ...ctx.companies[0]!, name: "Acme Corp" };

    const after = await Effect.runPromise(ctx.memory.graph(alice, { companyId: ACME }));

    expect(before.documents[0]?.title).toBe("Acme");
    expect(after.documents[0]?.title).toBe("Acme Corp");
    expect(ctx.calls.calls("graph")).toBe(1);
  });

  test.each(reads)(
    "an older cached $read is served at once and reloaded once behind it",
    async (read) => {
      const ctx = setup();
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
      ctx.clock.advance(61_000);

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
    const ctx = setup();

    await seeded(ctx, { companyId: ACME });
    await read.run(ctx, { companyId: ACME });
    ctx.clock.advance(60 * 60 * 1000 + 1);
    await read.run(ctx, { companyId: ACME });

    expect(ctx.calls.calls(read.method)).toBe(2);
  });

  test.each(reads)("a $read load that races a write is not kept", async (read) => {
    const ctx = setup();

    await seeded(ctx, { companyId: ACME });

    const release = ctx.calls.hold(read.method);
    const racing = read.run(ctx, { companyId: ACME });

    await eventually(() => ctx.calls.calls(read.method) === 1);
    await Effect.runPromise(ctx.memory.addNote(alice, { companyId: ACME, text: "Uses Postgres." }));
    release();

    expect(JSON.stringify(await racing)).not.toContain("Uses Postgres.");
    expect(JSON.stringify(await read.run(ctx, { companyId: ACME }))).toContain("Uses Postgres.");
    expect(ctx.calls.calls(read.method)).toBe(2);

    await read.run(ctx, { companyId: ACME });

    expect(ctx.calls.calls(read.method)).toBe(2);
  });

  test.each([
    {
      read: "graph",
      method: "graph" as const,
      run: (ctx: Setup, actor: typeof alice) => Effect.runPromise(ctx.memory.graph(actor, {})),
    },
    {
      read: "knowledge",
      method: "profile" as const,
      run: (ctx: Setup, actor: typeof alice) => Effect.runPromise(ctx.memory.knowledge(actor, {})),
    },
  ])("workspaces never share a cached $read", async ({ method, run }) => {
    const ctx = setup();
    const mallory = { userId: "mallory", activeWorkspaceId: "ws2" };

    await Effect.runPromise(ctx.memory.addNote(alice, { text: "Roadrunner fact." }));
    await Effect.runPromise(ctx.memory.addNote(mallory, { text: "Other fact." }));

    const own = JSON.stringify(await run(ctx, alice));
    const other = JSON.stringify(await run(ctx, mallory));

    expect(own).toContain("Roadrunner fact.");
    expect(own).not.toContain("Other fact.");
    expect(other).toContain("Other fact.");
    expect(other).not.toContain("Roadrunner fact.");
    expect(ctx.calls.calls(method)).toBe(2);
  });

  test("with the Kv down, reads come from the store", async () => {
    const ctx = setup({ kv: downKv });

    await Effect.runPromise(ctx.memory.addNote(alice, { text: "We close deals in Q4." }));

    const first = await Effect.runPromise(ctx.memory.graph(alice, {}));
    const second = await Effect.runPromise(ctx.memory.graph(alice, {}));
    const knowledge = await Effect.runPromise(ctx.memory.knowledge(alice, {}));

    expect(second).toEqual(first);
    expect(first.totals.sources).toBe(1);
    expect(knowledge.facts.map((fact) => fact.text)).toEqual(["We close deals in Q4."]);
    expect(ctx.calls.calls("graph")).toBe(2);
  });

  test("a write while a copy is made leaves the copy stale", async () => {
    const ctx = setup();

    await Effect.runPromise(ctx.memory.addNote(alice, { companyId: ACME, text: "Seed fact." }));

    const release = ctx.calls.hold("listSources");

    await Effect.runPromise(ctx.memory.refresh(alice));
    await eventually(() => ctx.calls.calls("listSources") >= 1);
    await Effect.runPromise(ctx.memory.addNote(alice, { companyId: ACME, text: "Uses Postgres." }));
    release();
    await eventually(() => ctx.copy.rows().length >= 1);
    await Bun.sleep(5);

    expect(await ctx.kv.get(`memory:fresh:${ns("ws1", ACME)}`)).toBeNull();
  });
});
