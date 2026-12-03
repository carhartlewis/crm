import { describe, expect, test } from "bun:test";
import { callKind } from "@comp/core/chat";
import type { LocalTool } from "@comp/integrations/gateway";
import { Schema } from "effect";
import { makeCompanies } from "./Companies.ts";
import { makeRecords } from "./Records.ts";
import { createMemoryCompanyStore } from "./record-store-memory.ts";
import {
  agentContext,
  answer,
  type CompDirectory,
  type CompToolDeps,
  compTools,
  type DirectoryCompany,
  tool,
} from "./comp-tools.ts";

const caller = { userId: "user_ana", workspaceId: "ws_a" };

const directory: CompDirectory = {
  companies: async (workspaceId, query) =>
    workspaceId === "ws_a" && "acme".includes(query.toLowerCase())
      ? [
          {
            id: "com_1",
            name: "Acme",
            domain: "acme.com",
            industry: null,
            employee_count: null,
            city: null,
            country: null,
            location: null,
            description: null,
            ownerName: "Ana",
            contacts: 0,
            openDeals: 0,
            lastActivityAt: null,
            createdAt: "2026-11-26T00:00:00.000Z",
            archivedAt: null,
            enrichedAt: null,
          },
        ]
      : [],
  company: async () => null,
  contacts: async () => [],
  contact: async () => null,
  deals: async () => [],
  deal: async () => null,
  members: async () => [{ id: "user_ana", name: "Ana", email: "ana@example.com", role: "owner" }],
  workspace: async (workspaceId) =>
    workspaceId === "ws_a" ? { name: "Comp AI", website: "trycomp.ai" } : null,
};

const memoryCalls: string[] = [];

const memory: CompToolDeps["memory"] = {
  brandGuidelines: async () => ({
    ok: true,
    value: { domain: "acme.test", source: "Acme uses navy." },
  }),
  knowledge: async () => ({
    ok: true,
    value: { enabled: true, profile: [], facts: [], sources: [] },
  }),
  search: async (who, input) => {
    memoryCalls.push(`search ${who.workspaceId} ${input.query}`);

    return { ok: true, value: [] };
  },
  remember: async (who, input) => {
    memoryCalls.push(`remember ${who.workspaceId} ${input.companyId ?? "workspace"}`);

    return { ok: true, value: null };
  },
  forget: async () => ({ ok: false, status: 404, message: "No such fact" }),
  research: async () => ({ ok: true, value: null }),
};

function setup(overrides: Partial<CompToolDeps> = {}) {
  const store = createMemoryCompanyStore(["ws_a:user_ana"]);

  return {
    store,
    tools: compTools(
      {
        directory,
        companies: makeCompanies(store.store),
        records: makeRecords(store.store),
        memory,
        web: null,
        jev: null,
        ...overrides,
      },
      caller,
    ),
  };
}

const byName = (tools: readonly LocalTool[], name: string) => {
  const found = tools.find((entry) => entry.tool.name === `comp__${name}`);

  if (!found) throw new Error(`no tool ${name}`);

  return found;
};

const text = (result: { content: unknown }) =>
  // SAFETY: every CRM tool answers with one text part.
  (result.content as [{ text: string }])[0].text;

describe("agent context", () => {
  test("names the member and their workspace", async () => {
    expect(await agentContext(directory, caller)).toEqual({
      workspace: { name: "Comp AI", website: "trycomp.ai" },
      member: { id: "user_ana", name: "Ana", email: "ana@example.com", role: "owner" },
    });
  });

  test("is null for someone outside the workspace", async () => {
    expect(await agentContext(directory, { ...caller, userId: "user_bob" })).toBeNull();
    expect(await agentContext(directory, { ...caller, workspaceId: "ws_b" })).toBeNull();
  });
});

describe("CRM tools", () => {
  test("reads are marked read-only, writes are not, and forget is destructive", () => {
    const { tools } = setup();

    const hints = Object.fromEntries(
      tools.map((entry) => [entry.tool.name, entry.tool.annotations]),
    );

    expect(hints["comp__list_companies"]?.readOnlyHint).toBe(true);
    expect(hints["comp__create_company"]?.readOnlyHint).toBe(false);
    expect(hints["comp__forget"]?.destructiveHint).toBe(true);
    expect(byName(tools, "list_companies").tool.inputSchema.type).toBe("object");
  });

  test("a call with misnamed parameters is told the names the tool takes", async () => {
    const { tools } = setup();

    const misnamed = await byName(tools, "get_contact").call({ contactId: "ctc_1" });

    expect(misnamed.isError).toBe(true);
    expect(text(misnamed)).toBe(
      "Invalid input for comp__get_contact. Unknown parameters: contactId. comp__get_contact takes id.",
    );

    const missing = await byName(tools, "list_companies").call({ limit: 0 });

    expect(text(missing)).toBe(
      "Invalid input for comp__list_companies. comp__list_companies takes query?, limit?, order?, after?.",
    );
  });

  test("a refusal after unknown parameters names them", async () => {
    const { tools } = setup();

    const refused = await byName(tools, "create_company").call({ name: "", companyName: "Globex" });

    expect(text(refused)).toEndWith(
      "Unknown parameters: companyName. comp__create_company takes name, domain?.",
    );

    const plain = await byName(tools, "create_company").call({ name: "" });

    expect(text(plain)).not.toContain("takes");
  });

  test("lists the caller's workspace companies", async () => {
    const result = await byName(setup().tools, "list_companies").call({ query: "ac" });

    expect(JSON.parse(text(result)).companies[0].name).toBe("Acme");
  });

  test("creates a company as the caller, through the shared rules", async () => {
    const { tools, store } = setup();

    const created = await byName(tools, "create_company").call({
      name: "  Globex ",
      domain: "https://globex.com",
    });

    expect(created.isError).toBeUndefined();
    expect([...store.rows().values()]).toMatchObject([
      { name: "Globex", domain: "globex.com", ownerId: "user_ana", workspaceId: "ws_a" },
    ]);

    const invalid = await byName(tools, "create_company").call({ name: "" });

    expect(invalid.isError).toBe(true);
  });

  test("never adds a person without their company", async () => {
    const { tools } = setup();

    const results = await Promise.all([
      byName(tools, "create_contact").call({ first_name: "David" }),
      byName(tools, "create_contact").call({ first_name: "David", company_id: null }),
      byName(tools, "update_contact").call({ id: "ctc_x", company_id: null }),
    ]);

    expect(results.map((result) => result.isError)).toEqual([true, true, true]);
  });

  test("a record's read brings its related records, filtered to it", async () => {
    const asked: string[] = [];
    const acme = (await directory.companies("ws_a", "", 1))[0];

    if (!acme) throw new Error("no Acme");

    const related: CompDirectory = {
      ...directory,
      company: async (_, id) => (id === "com_1" ? { ...acme, contacts: 1, openDeals: 0 } : null),
      contacts: async (workspaceId, _, filter) => {
        asked.push(`contacts ${workspaceId} ${filter.companyId}|${filter.dealId}`);

        return [];
      },
      deals: async (workspaceId, _, filter) => {
        asked.push(`deals ${workspaceId} ${filter.companyId}|${filter.contactId}|${filter.stage}`);

        return [];
      },
    };

    const result = await byName(setup({ directory: related }).tools, "get_company").call({
      id: "com_1",
    });

    expect(JSON.parse(text(result))).toMatchObject({
      name: "Acme",
      contactCount: 1,
      openDealCount: 0,
      contacts: [],
      deals: [],
    });
    expect(asked.toSorted()).toEqual(["contacts ws_a com_1|", "deals ws_a com_1||"]);
  });

  test("a record's read says when it was archived and last researched", async () => {
    const acme = (await directory.companies("ws_a", "", 1))[0];

    if (!acme) throw new Error("no Acme");

    const archived: CompDirectory = {
      ...directory,
      company: async () => ({
        ...acme,
        archivedAt: "2026-11-01T00:00:00.000Z",
        enrichedAt: "2026-10-01T00:00:00.000Z",
      }),
    };

    const result = await byName(setup({ directory: archived }).tools, "get_company").call({
      id: "com_1",
    });

    expect(JSON.parse(text(result))).toMatchObject({
      archivedAt: "2026-11-01T00:00:00.000Z",
      enrichedAt: "2026-10-01T00:00:00.000Z",
    });
  });

  test("list tools page through every record in creation order", async () => {
    const pages: unknown[] = [];
    const acme = (await directory.companies("ws_a", "", 1))[0];

    if (!acme) throw new Error("no Acme");

    const withId = (id: string): DirectoryCompany => ({ ...acme, id });
    const rows = ["com_1", "com_2", "com_3"].map(withId);

    const paged: CompDirectory = {
      ...directory,
      companies: async (_, __, limit, page) => {
        pages.push({ limit, page });

        const after = page?.order === "oldest" ? page.after : null;
        const start = after ? rows.findIndex((row) => row.id === after) + 1 : 0;

        return rows.slice(start, start + limit);
      },
      contacts: async (_, __, ___, limit, page) => {
        pages.push({ limit, page });

        return [];
      },
      deals: async (_, __, ___, limit, page) => {
        pages.push({ limit, page });

        return [];
      },
    };

    const { tools } = setup({ directory: paged });
    const list = byName(tools, "list_companies");

    const first = JSON.parse(text(await list.call({ order: "oldest", limit: 2 })));

    expect(first.companies.map((row: { id: string }) => row.id)).toEqual(["com_1", "com_2"]);
    expect(first.next).toBe("com_2");

    const last = JSON.parse(text(await list.call({ order: "oldest", limit: 2, after: "com_2" })));

    expect(last.companies.map((row: { id: string }) => row.id)).toEqual(["com_3"]);
    expect(last.next).toBeNull();

    // A row's cursor (creation time and id) is what `next` names, so the page still follows when
    // that record is deleted; the cursor itself is never in the answer.
    const withCursor: DirectoryCompany[] = rows.map((row, index) =>
      Object.assign({}, row, { cursor: `2026-11-2${index}|${row.id}` }),
    );

    const cursored = setup({
      directory: { ...paged, companies: async (_, __, limit) => withCursor.slice(0, limit) },
    });

    const page = JSON.parse(
      text(await byName(cursored.tools, "list_companies").call({ order: "oldest", limit: 2 })),
    );

    expect(page.next).toBe("2026-11-21|com_2");
    expect(page.companies[0]).not.toHaveProperty("cursor");

    // Name order answers as before: no `next`.
    const byNameAnswer = JSON.parse(text(await list.call({ limit: 5 })));

    expect(byNameAnswer).not.toHaveProperty("next");
    expect((await list.call({ after: "com_1" })).isError).toBe(true);

    await byName(tools, "list_contacts").call({ order: "oldest", after: "ctc_1" });
    await byName(tools, "list_deals").call({ order: "oldest" });

    expect(pages).toEqual([
      { limit: 2, page: { order: "oldest", after: null } },
      { limit: 2, page: { order: "oldest", after: "com_2" } },
      { limit: 5, page: { order: "name" } },
      { limit: 50, page: { order: "oldest", after: "ctc_1" } },
      { limit: 50, page: { order: "oldest", after: null } },
    ]);

    for (const name of ["list_companies", "list_contacts", "list_deals"])
      expect(byName(tools, name).tool.annotations?.readOnlyHint).toBe(true);
  });

  test("refuses input that doesn't match the schema", async () => {
    expect((await byName(setup().tools, "get_company").call({ id: 4 })).isError).toBe(true);
  });

  test("memory tools act in the caller's workspace and pass failures on", async () => {
    const { tools } = setup();

    await byName(tools, "search_memory").call({ query: "renewal" });

    expect(memoryCalls).toContain("search ws_a renewal");
    expect(text(await byName(tools, "forget").call({ factId: "f1" }))).toBe("No such fact");
  });

  test.each(["contact", "deal"] as const)(
    "reading a %s includes its own saved knowledge and preserves memory failures",
    async (kind) => {
      const record = {
        id: kind === "contact" ? "ctc_1" : "del_1",
        name: "Acme record",
        title: null,
        email: null,
        phone: null,
        companyId: "com_1",
        companyName: "Acme",
        ownerName: "Ana",
        lastActivityAt: null,
        stage: "new",
        amount: null,
        currency: "USD",
        expectedCloseDate: null,
        description: null,
        closedReason: null,
        archivedAt: null,
        enrichedAt: null,
      };

      const knowledge = {
        ok: true as const,
        value: {
          enabled: true,
          profile: [{ id: "f1", text: "Prefers email." }],
          facts: [],
          sources: [],
        },
      };

      const failure = { ok: false as const, status: 502 as const, message: "Memory unavailable." };
      const requests: unknown[] = [];

      await Promise.all(
        [knowledge, failure].map(async (result) => {
          const { tools } = setup({
            directory: {
              ...directory,
              contact: async () => record,
              deal: async () => record,
            },
            memory: {
              ...memory,
              knowledge: async (who, target) => {
                requests.push({ who, target });

                return result;
              },
            },
          });

          const response = await byName(tools, `get_${kind}`).call({ id: record.id });

          expect(response.isError).toBeUndefined();
          expect(JSON.parse(text(response))).toMatchObject({ id: record.id, memory: result });
        }),
      );

      expect(requests).toEqual(
        [knowledge, failure].map(() => ({
          who: caller,
          target: kind === "contact" ? { contactId: record.id } : { dealId: record.id },
        })),
      );

      const { tools } = setup({
        memory: {
          ...memory,
          knowledge: async () => {
            throw new Error("A missing record must not read memory");
          },
        },
      });

      expect((await byName(tools, `get_${kind}`).call({ id: record.id })).isError).toBe(true);
    },
  );

  test("a fact the agent saves without a company goes to the company it names", async () => {
    const remember = byName(setup().tools, "remember");

    memoryCalls.length = 0;
    await remember.call({ text: "Acme renewed SOC 2 in September" });
    await remember.call({ text: "We moved our office" });

    expect(memoryCalls).toEqual(["remember ws_a com_1", "remember ws_a workspace"]);
  });

  test("context.dev tools appear only with a key, and read what the agent asks", async () => {
    expect(setup().tools.some((entry) => entry.tool.name === "comp__lookup_company")).toBe(false);

    const tools = compTools(
      {
        directory,
        companies: makeCompanies(createMemoryCompanyStore([]).store),
        records: makeRecords(createMemoryCompanyStore([]).store),
        memory,
        jev: null,
        web: {
          lookup: async (query) =>
            "domain" in query ? { ...EMPTY_PROFILE, domain: query.domain, name: "Acme" } : null,
          readPage: async (url) => `# Page at ${url}`,
          findPerson: async () => null,
        },
      },
      caller,
    );

    expect(
      JSON.parse(text(await byName(tools, "lookup_company").call({ domain: "acme.com" }))),
    ).toMatchObject({ domain: "acme.com", name: "Acme" });
    expect((await byName(tools, "lookup_company").call({})).isError).toBe(true);
    expect(text(await byName(tools, "read_web_page").call({ url: "https://acme.com" }))).toContain(
      "# Page at https://acme.com",
    );
    expect(byName(tools, "read_web_page").tool.annotations?.readOnlyHint).toBe(true);
  });
});

const EMPTY_PROFILE = {
  domain: "",
  name: null,
  description: null,
  slogan: null,
  industries: [],
  address: null,
  socials: [],
  links: {},
  email: null,
  phone: null,
  stock: null,
};

describe("the agent's comp-tools skill", () => {
  // The agent calls these tools without their schemas in view, from the signatures in this
  // skill; a stale line there makes it send names the tool drops.
  const skill = new URL(
    "../../../agent/agents/comp/agent/skills/comp-tools/SKILL.md",
    import.meta.url,
  );

  test("lists every CRM tool with the parameters it takes", async () => {
    // SAFETY: listing tools never calls these services; each only decides that its tools exist.
    const present = {} as never;

    const tools = compTools(
      {
        directory,
        companies: present,
        mailDb: present,
        readMail: present,
        sendMail: present,
        calendarTokens: present,
        syncMail: present,
        records: present,
        memory,
        web: present,
        jev: null,
        intel: present,
        fields: present,
        enrichment: { enrichment: present, matches: present },
      },
      caller,
    );

    const signatures = tools.map((entry) => {
      const { properties, required: names } = entry.tool.inputSchema;
      const required = new Set(names ?? []);

      const params = Object.keys(properties ?? {}).map((name) =>
        required.has(name) ? name : `${name}?`,
      );

      const access = entry.tool.annotations?.readOnlyHint ? "R" : "W";

      return `${access} connections__${entry.tool.name}(${params.join(", ")})`;
    });

    const listed = (await Bun.file(skill).text())
      .split("\n")
      .filter((line) => /^[RW] connections__comp__/.test(line));

    expect(listed).toEqual(signatures);
  });
});

const deliver = {
  name: "deliver_note",
  description: "Delivers a note.",
  readOnly: false,
  input: Schema.Struct({}),
};

const ok = async () => answer("ok");

describe("tool annotations", () => {
  test("a tool that reaches the open world says so, and the agent treats it as risky", () => {
    const sends = tool({ ...deliver, openWorld: true }, ok).tool;

    expect(sends.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: true,
    });
    expect(callKind(sends.name, sends.annotations)).toBe("risky");
  });

  test("other tools leave openWorldHint out and stay plain changes", () => {
    const plain = tool(deliver, ok).tool;

    expect(plain.annotations).toEqual({ readOnlyHint: false, destructiveHint: false });
    expect(callKind(plain.name, plain.annotations)).toBe("change");
  });
});

describe("comp__start_workflow", () => {
  test("is listed only when workflows can start, as a write that is not destructive", () => {
    expect(setup().tools.some((entry) => entry.tool.name === "comp__start_workflow")).toBe(false);

    const { tools } = setup({ startWorkflow: async () => ({ ok: true, id: "wfk_1" }) });

    expect(byName(tools, "start_workflow").tool.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
    });
  });

  test("is not listed for a workflow's own steps and agent sessions", () => {
    const store = createMemoryCompanyStore(["ws_a:user_ana"]).store;

    const tools = compTools(
      {
        directory,
        companies: makeCompanies(store),
        records: makeRecords(store),
        memory,
        web: null,
        jev: null,
        startWorkflow: async () => ({ ok: true, id: "wfk_1" }),
      },
      { ...caller, origin: "workflow" },
    );

    expect(tools.some((entry) => entry.tool.name === "comp__start_workflow")).toBe(false);
  });

  test("starts a draft with the member's request and answers its link", async () => {
    const started: unknown[] = [];

    const { tools } = setup({
      startWorkflow: async (who, input) => {
        started.push({ who, input });

        return { ok: true, id: "wfk_1" };
      },
    });

    const result = await byName(tools, "start_workflow").call({
      name: "Research deal contacts",
      request: "When a deal is created, research its contacts",
    });

    expect(JSON.parse(text(result))).toEqual({ id: "wfk_1", note: expect.any(String) });
    expect(started).toEqual([
      {
        who: caller,
        input: {
          name: "Research deal contacts",
          request: "When a deal is created, research its contacts",
        },
      },
    ]);

    const refused = setup({
      startWorkflow: async () => ({ ok: false, message: "The workflow agent is not available." }),
    });

    const failed = await byName(refused.tools, "start_workflow").call({ name: "x", request: "y" });

    expect(failed.isError).toBe(true);
  });
});
