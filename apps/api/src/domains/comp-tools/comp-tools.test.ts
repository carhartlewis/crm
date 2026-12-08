import { describe, expect, test } from "bun:test";
import { AlreadyAdopted, Forbidden } from "@comp/core/api";
import { callKind } from "@comp/core/chat";
import { type Context, Effect, Layer, Schema } from "effect";
import type { ComplianceService } from "../compliance/compliance.ts";
import { ComplianceReads } from "../compliance/compliance-reads.ts";
import { Structure } from "../structure/structure.ts";
import { Tasks } from "../tasks/tasks.ts";
import { agentContext } from "./agent-context.ts";
import { type AgentTool, answer, type ToolArguments, tool } from "./agent-tool.ts";
import type { CompDirectoryService } from "./comp-directory.ts";
import { type CompToolDeps, compTools } from "./comp-tool-list.ts";
import { jevSubject } from "./jev-subject-adapter.ts";

const caller = { userId: "user_ana", workspaceId: "ws_a" };

const directory: CompDirectoryService = {
  companies: (workspaceId, query) =>
    Effect.succeed(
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
    ),
  company: () => Effect.succeed(null),
  contacts: () => Effect.succeed([]),
  contact: () => Effect.succeed(null),
  deals: () => Effect.succeed([]),
  deal: () => Effect.succeed(null),
  members: () =>
    Effect.succeed([{ id: "user_ana", name: "Ana", email: "ana@example.com", role: "owner" }]),
  workspace: (workspaceId) =>
    Effect.succeed(workspaceId === "ws_a" ? { name: "Comp AI", website: "trycomp.ai" } : null),
};

const memoryCalls: string[] = [];

const memory: CompToolDeps["memory"] = {
  brandGuidelines: () =>
    Effect.succeed({
      ok: true as const,
      value: { domain: "acme.test", source: "Acme uses navy." },
    }),
  search: (who, input) =>
    Effect.sync(() => {
      memoryCalls.push(`search ${who.workspaceId} ${input.query}`);

      return { ok: true as const, value: [] };
    }),
  remember: (who, input) =>
    Effect.sync(() => {
      memoryCalls.push(`remember ${who.workspaceId} ${input.companyId ?? "workspace"}`);

      return { ok: true as const, value: null };
    }),
  forget: () =>
    Effect.succeed({ ok: false as const, status: 404 as const, message: "No such fact" }),
  research: () => Effect.succeed({ ok: true as const, value: null }),
};

/** Facts the agent gives no company for go to the one they name; no Jev in tests. */
const subject = jevSubject(null);

const base = { directory, memory, web: null, subject };

function setup(overrides: Partial<CompToolDeps> = {}) {
  return {
    tools: compTools({ ...base, ...overrides }, caller),
  };
}

// SAFETY: listing tools never calls these services; each only decides that its tools exist.
const present = {} as never;

const compliance: CompToolDeps["compliance"] = {
  reads: present,
  compliance: present,
  controls: present,
  evidence: present,
  tasks: present,
  people: present,
  policies: present,
  vendors: present,
  risks: present,
  structure: present,
};

/** A service with only the methods a test calls: any other dies when called. */
const mocked = <I, S extends object>(key: Context.Key<I, S>, methods: Layer.PartialEffectful<S>) =>
  Effect.runSync(
    Effect.gen(function* () {
      return yield* key;
    }).pipe(Effect.provide(Layer.mock(key)(methods))),
  );

const byName = (tools: readonly AgentTool[], name: string) => {
  const found = tools.find((entry) => entry.tool.name === `comp__${name}`);

  if (!found) throw new Error(`no tool ${name}`);

  return { tool: found.tool, call: (args: ToolArguments) => Effect.runPromise(found.call(args)) };
};

const text = (result: { content: unknown }) =>
  // SAFETY: every CRM tool answers with one text part.
  (result.content as [{ text: string }])[0].text;

describe("agent context", () => {
  test("names the member and their workspace", async () => {
    expect(await Effect.runPromise(agentContext(directory, caller))).toEqual({
      workspace: { name: "Comp AI", website: "trycomp.ai" },
      member: { id: "user_ana", name: "Ana", email: "ana@example.com", role: "owner" },
    });
  });

  test("is null for someone outside the workspace", async () => {
    expect(
      await Effect.runPromise(agentContext(directory, { ...caller, userId: "user_bob" })),
    ).toBeNull();
    expect(
      await Effect.runPromise(agentContext(directory, { ...caller, workspaceId: "ws_b" })),
    ).toBeNull();
  });
});

describe("gateway tools", () => {
  test("reads are marked read-only, writes are not, and forget is destructive", () => {
    const { tools } = setup();

    const hints = Object.fromEntries(
      tools.map((entry) => [entry.tool.name, entry.tool.annotations]),
    );

    expect(hints["comp__list_members"]?.readOnlyHint).toBe(true);
    expect(hints["comp__remember"]?.readOnlyHint).toBe(false);
    expect(hints["comp__forget"]?.destructiveHint).toBe(true);
    expect(byName(tools, "list_members").tool.inputSchema.type).toBe("object");
  });

  test("every tool states readOnlyHint, and every write states destructiveHint", () => {
    const unstated = setup({ compliance })
      .tools.filter(({ tool: entry }) => {
        const hints = entry.annotations ?? {};

        return !("readOnlyHint" in hints) || (!hints.readOnlyHint && !("destructiveHint" in hints));
      })
      .map(({ tool: entry }) => entry.name);

    expect(unstated).toEqual([]);
  });

  test("the CRM's tools are no longer listed (spec 4.10)", () => {
    const names = setup({ compliance }).tools.map((entry) => entry.tool.name);

    for (const gone of [
      "list_companies",
      "get_contact",
      "create_deal",
      "log_activity",
      "send_email",
      "find_people",
      "set_field_value",
    ]) {
      expect(names).not.toContain(`comp__${gone}`);
    }
  });

  test("a call with misnamed parameters is told the names the tool takes", async () => {
    const { tools } = setup();

    const misnamed = await byName(tools, "search_memory").call({ q: "renewal" });

    expect(misnamed.isError).toBe(true);
    expect(text(misnamed)).toBe(
      "Invalid input for comp__search_memory. Unknown parameters: q. comp__search_memory takes query, companyId?, contactId?, dealId?.",
    );
  });

  test("a refusal after unknown parameters names them", async () => {
    const { tools } = setup();

    const refused = await byName(tools, "forget").call({ factId: "f1", fact: "x" });

    expect(text(refused)).toEndWith(
      "Unknown parameters: fact. comp__forget takes factId, companyId?, contactId?, dealId?.",
    );

    const plain = await byName(tools, "forget").call({ factId: "f1" });

    expect(text(plain)).not.toContain("takes");
  });

  test("refuses input that doesn't match the schema", async () => {
    expect((await byName(setup().tools, "search_memory").call({ query: 4 })).isError).toBe(true);
  });

  test("memory tools act in the caller's workspace and pass failures on", async () => {
    const { tools } = setup();

    await byName(tools, "search_memory").call({ query: "renewal" });

    expect(memoryCalls).toContain("search ws_a renewal");
    expect(text(await byName(tools, "forget").call({ factId: "f1" }))).toBe("No such fact");
  });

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
        ...base,
        web: {
          lookup: (query) =>
            Effect.succeed(
              "domain" in query ? { ...EMPTY_PROFILE, domain: query.domain, name: "Acme" } : null,
            ),
          readPage: (url) => Effect.succeed(`# Page at ${url}`),
          findPerson: () => Effect.succeed(null),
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

describe("compliance tools (spec 11)", () => {
  const tools = setup({ compliance }).tools;
  const hints = (name: string) => byName(tools, name).tool.annotations;

  const READS = [
    "list_frameworks",
    "get_framework_score",
    "list_requirements",
    "list_controls",
    "get_control",
    "search_scf",
    "list_tasks",
    "list_people",
    "list_policies",
    "get_policy",
    "list_policy_templates",
    "get_policy_template",
    "list_vendors",
    "get_vendor",
    "list_risks",
    "get_risk",
  ];

  /** The structure writes, which a workflow's steps never get (ADR 0067). */
  const STRUCTURE_WRITES = [
    "create_framework",
    "update_framework",
    "add_requirements",
    "update_requirement",
    "restore_requirement",
    "link_controls",
    "create_control",
    "update_control_definition",
    "add_evidence_item",
    "update_evidence_item",
    "remove_requirement",
    "unlink_control",
    "unlink_evidence",
  ];

  const DESTRUCTIVE = [
    "archive_framework",
    "remove_requirement",
    "unlink_control",
    "unlink_evidence",
    "revoke_evidence_proof",
    "publish_policy",
    "accept_risk",
    "archive_record",
  ];

  test("reads are read-only and their names say no change", () => {
    for (const name of READS) {
      expect(hints(name)).toEqual({ readOnlyHint: true, destructiveHint: false });
      expect(callKind(`comp__${name}`, hints(name))).toBe("read");
    }
  });

  test("writes are honest about what they can undo", () => {
    const writes = tools
      .map((entry) => entry.tool.name.replace(/^comp__/, ""))
      .filter(
        (name) =>
          READS.includes(name) === false &&
          byName(tools, name).tool.annotations?.readOnlyHint === false,
      );

    for (const name of writes) {
      expect(hints(name)?.destructiveHint).toBe(DESTRUCTIVE.includes(name) || name === "forget");
    }

    for (const name of DESTRUCTIVE) expect(callKind(`comp__${name}`, hints(name))).toBe("risky");

    expect(callKind("comp__update_control", hints("update_control"))).toBe("change");
  });

  test("list_controls takes only a known control state", async () => {
    const refused = await byName(tools, "list_controls").call({ state: "green" });

    expect(refused.isError).toBe(true);
    expect(
      JSON.stringify(byName(tools, "list_controls").tool.inputSchema.properties?.["state"]),
    ).toContain(JSON.stringify(["passing", "failing", "incomplete", "accepted", "not_applicable"]));
  });

  test("a workflow's steps never get publish_policy or accept_risk", () => {
    const names = compTools({ ...base, compliance }, { ...caller, origin: "workflow" }).map(
      (entry) => entry.tool.name,
    );

    expect(names).toContain("comp__create_task");
    expect(names).not.toContain("comp__publish_policy");
    expect(names).not.toContain("comp__accept_risk");
  });

  test("a workflow's steps read a framework's requirements but never change its structure", () => {
    const names = compTools({ ...base, compliance }, { ...caller, origin: "workflow" }).map(
      (entry) => entry.tool.name.replace(/^comp__/, ""),
    );

    expect(names).toContain("list_requirements");
    expect(names).toContain("adopt_framework");

    for (const name of STRUCTURE_WRITES) expect(names).not.toContain(name);

    const chat = tools.map((entry) => entry.tool.name.replace(/^comp__/, ""));

    for (const name of STRUCTURE_WRITES) expect(chat).toContain(name);
  });

  describe("structure edits (ADR 0067)", () => {
    const calls: unknown[] = [];

    const record =
      <A extends object>(name: string, result: A) =>
      (...args: readonly unknown[]) =>
        Effect.sync(() => {
          calls.push([name, ...args]);

          return { ...result, txid: 7 };
        });

    const structure = mocked(Structure, {
      createFramework: record("createFramework", {
        id: "frm_c",
        key: "custom-acme-standard",
        requirement_ids: ["req_1", "req_2"],
      }),
      linkControls: record("linkControls", {
        controls: [{ id: "ctl_1", code: "IAC-02" }],
      }),
      createControl: record("createControl", { id: "ctl_c", code: "CUSTOM-1" }),
      addEvidenceItem: record("addEvidenceItem", { id: "evd_c", code: "E-CUSTOM-C1" }),
      unlinkEvidence: record("unlinkEvidence", { unlinked: true as const }),
      removeRequirement: () =>
        Effect.fail(
          new Forbidden({ message: "Only owners and admins can change a framework's structure." }),
        ),
    });

    const reads = mocked(ComplianceReads, {
      requirements: (...args) =>
        Effect.sync(() => {
          calls.push(["requirements", ...args]);

          return {
            framework: {
              id: "frm_c",
              key: "custom-acme-standard",
              name: "Acme standard",
              source: "custom",
              status: "active",
            },
            requirements: [],
          };
        }),
    });

    const tasks = mocked(Tasks, {
      create: (...args) =>
        Effect.sync(() => {
          calls.push(["createTask", ...args]);

          return { txid: 7 };
        }),
    });

    const edits = setup({ compliance: { ...compliance, structure, reads, tasks } }).tools;
    const actor = { userId: "user_ana", activeWorkspaceId: "ws_a" };

    const call = async (name: string, args: ToolArguments) => {
      calls.length = 0;

      return byName(edits, name).call(args);
    };

    test("create_framework takes the requirements and their links in one call, as the caller", async () => {
      const input = {
        name: "Acme standard",
        description: "What our customers ask of us.",
        requirements: [
          { code: "AC-1", name: "Access", controls: [{ control: "IAC-02" }] },
          {
            code: "AC-1.1",
            parent_code: "AC-1",
            controls: [{ control: "ctl_c", relationship: "subset_of", strength: 6 }],
          },
        ],
      };

      const result = await call("create_framework", input);

      expect(JSON.parse(text(result))).toEqual({
        id: "frm_c",
        key: "custom-acme-standard",
        requirement_ids: ["req_1", "req_2"],
      });
      expect(calls).toEqual([["createFramework", actor, input]]);
      expect(callKind("comp__create_framework", hints("create_framework"))).toBe("change");
    });

    test("a link's relationship and strength are checked before the service is called", async () => {
      calls.length = 0;

      const refused = await Promise.all(
        [
          { control: "IAC-02", relationship: "maps_to" },
          { control: "IAC-02", strength: 11 },
          { control_id: "ctl_1" },
        ].map((link) =>
          byName(edits, "link_controls").call({ requirement_id: "req_1", controls: [link] }),
        ),
      );

      expect(refused.map((result) => result.isError)).toEqual([true, true, true]);
      expect(calls).toEqual([]);

      const schema = JSON.stringify(byName(edits, "link_controls").tool.inputSchema);

      expect(schema).toContain(JSON.stringify(["equal", "subset_of", "intersects_with"]));
      expect(schema).not.toContain("$ref");
    });

    test("link_controls answers each linked control's id and code", async () => {
      const result = await call("link_controls", {
        requirement_id: "req_1",
        controls: [{ control: "IAC-02" }],
      });

      expect(JSON.parse(text(result))).toEqual({ controls: [{ id: "ctl_1", code: "IAC-02" }] });
      expect(calls).toEqual([["linkControls", actor, "req_1", [{ control: "IAC-02" }]]]);
    });

    test("a custom control and its evidence item answer their ids and codes", async () => {
      const control = await call("create_control", {
        name: "Customer data deletion",
        description: "Customer data is deleted within 30 days of a request.",
        cadence: "quarterly",
      });

      expect(JSON.parse(text(control))).toEqual({ id: "ctl_c", code: "CUSTOM-1" });

      const item = await call("add_evidence_item", {
        control_ids: ["ctl_c"],
        name: "Deletion log",
        frequency: "quarterly",
      });

      expect(JSON.parse(text(item))).toEqual({ id: "evd_c", code: "E-CUSTOM-C1" });
      expect(calls).toEqual([
        [
          "addEvidenceItem",
          actor,
          { control_ids: ["ctl_c"], name: "Deletion log", frequency: "quarterly" },
        ],
      ]);
      expect(
        (await call("add_evidence_item", { control_ids: ["ctl_c"], name: "x", frequency: "daily" }))
          .isError,
      ).toBe(true);
    });

    test("a member's removal is refused with who can do it", async () => {
      const refused = await call("remove_requirement", { id: "req_1" });

      expect(refused.isError).toBe(true);
      expect(text(refused)).toBe("Only owners and admins can change a framework's structure.");
      expect(callKind("comp__remove_requirement", hints("remove_requirement"))).toBe("risky");
    });

    test("unlink_evidence passes the item and the control", async () => {
      const result = await call("unlink_evidence", { evidence_id: "evd_c", control_id: "ctl_c" });

      expect(JSON.parse(text(result))).toEqual({ unlinked: true });
      expect(calls).toEqual([["unlinkEvidence", actor, "evd_c", "ctl_c"]]);
    });

    test("list_requirements reads a framework by key, removed ones only when asked", async () => {
      await call("list_requirements", { framework: "custom-acme-standard" });

      expect(calls).toEqual([
        ["requirements", actor, { framework: "custom-acme-standard", includeRemoved: undefined }],
      ]);

      await call("list_requirements", { framework: "soc2", include_removed: true });

      expect(calls).toEqual([["requirements", actor, { framework: "soc2", includeRemoved: true }]]);
    });

    test("create_task links a framework and a requirement", async () => {
      const result = await call("create_task", {
        title: "Collect the deletion log",
        framework_id: "frm_c",
        requirement_id: "req_1",
      });

      const { id } = JSON.parse(text(result));

      expect(id).toStartWith("tsk_");
      expect(calls).toEqual([
        [
          "createTask",
          actor,
          { title: "Collect the deletion log", framework_id: "frm_c", requirement_id: "req_1", id },
          "agent",
        ],
      ]);
    });
  });

  describe("SOC 2 profiles", () => {
    const calls: string[] = [];

    const frameworks: ComplianceService = {
      supported: () => Effect.succeed([]),
      adopt: () =>
        Effect.fail(new AlreadyAdopted({ message: "This framework is adopted already." })),
      order: () => Effect.succeed({ txid: 1 }),
      updateProfiles: (_actor, id, profiles) =>
        Effect.sync(() => {
          calls.push(`profiles ${id} ${profiles.join(",")}`);

          return { txid: 1 };
        }),
      archive: (_actor, id) =>
        Effect.sync(() => {
          calls.push(`archive ${id}`);

          return { txid: 1 };
        }),
    };

    const soc2 = setup({ compliance: { ...compliance, compliance: frameworks } }).tools;

    test("change on the adopted framework, without archiving it", async () => {
      const result = await byName(soc2, "update_framework_profiles").call({
        id: "frm_1",
        profiles: ["security", "availability", "confidentiality"],
      });

      expect(JSON.parse(text(result))).toEqual({
        profiles: ["security", "availability", "confidentiality"],
      });
      expect(calls).toEqual(["profiles frm_1 security,availability,confidentiality"]);
      expect(callKind("comp__update_framework_profiles", hints("update_framework_profiles"))).toBe(
        "change",
      );
    });

    test("adopting SOC 2 again is refused with the way to change its profiles", async () => {
      const refused = await byName(soc2, "adopt_framework").call({
        key: "soc2",
        profiles: ["availability"],
      });

      expect(refused.isError).toBe(true);
      expect(text(refused)).toContain("This framework is adopted already.");
      expect(text(refused)).toContain("comp__update_framework_profiles");
      expect(text(refused)).toContain("current profiles");
    });
  });
});

describe("the agent's comp-tools skill", () => {
  // The agent calls these tools without their schemas in view, from the signatures in this
  // skill; a stale line there makes it send names the tool drops.
  const skill = new URL(
    "../../../../agent/agents/comp/agent/skills/comp-tools/SKILL.md",
    import.meta.url,
  );

  test("lists every CRM tool with the parameters it takes", async () => {
    const tools = compTools(
      {
        ...base,
        calendar: present,
        web: present,
        compliance,
        vendorFindings: present,
        pentests: present,
        startWorkflow: present,
        browserEvidence: present,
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

const ok = () => Effect.succeed(answer("ok"));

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

    const { tools } = setup({ startWorkflow: () => Effect.succeed({ ok: true, id: "wfk_1" }) });

    expect(byName(tools, "start_workflow").tool.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
    });
  });

  test("is not listed for a workflow's own steps and agent sessions", () => {
    const tools = compTools(
      { ...base, startWorkflow: () => Effect.succeed({ ok: true, id: "wfk_1" }) },
      { ...caller, origin: "workflow" },
    );

    expect(tools.some((entry) => entry.tool.name === "comp__start_workflow")).toBe(false);
  });

  test("starts a draft with the member's request and answers its link", async () => {
    const started: unknown[] = [];

    const { tools } = setup({
      startWorkflow: (who, input) =>
        Effect.sync(() => {
          started.push({ who, input });

          return { ok: true, id: "wfk_1" };
        }),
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
      startWorkflow: () =>
        Effect.succeed({ ok: false, message: "The workflow agent is not available." }),
    });

    const failed = await byName(refused.tools, "start_workflow").call({ name: "x", request: "y" });

    expect(failed.isError).toBe(true);
  });
});
