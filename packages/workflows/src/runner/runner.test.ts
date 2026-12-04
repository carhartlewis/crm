import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MAX_LOG_BYTES,
  OUTCOME_UNKNOWN_CODE,
  OUTCOME_UNKNOWN_MESSAGE,
  RUNNER_SOURCE,
  type RunnerEnvelope,
  type RunnerGrant,
  type StepToolRequest,
  type StepToolResponse,
} from "./index.ts";
import { retiredPresetByKey } from "../presets.ts";
import { FILL_LIST_LIMIT, FILL_MAX_ITEMS } from "../presets/fill-field.ts";

/** One request the fake gateway saw. */
interface Seen {
  readonly authorization: string | null;
  readonly preview: string | null;
  readonly body: StepToolRequest;
}

type Answer = (request: StepToolRequest, count: number) => Response;

const json = (body: StepToolResponse, status = 200) => Response.json(body, { status });

/** A fake API: records each step-tool call and answers with the test's handler. */
let seen: Seen[] = [];
let answer: Answer = () => json({ ok: true, output: null });
let server: ReturnType<typeof Bun.serve>;
let root = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "comp-runner-"));
  await writeFile(join(root, "runner.ts"), RUNNER_SOURCE);

  server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname !== "/api/agent/workflows/step-tool")
        return new Response("not found", { status: 404 });

      // SAFETY: the runner sends a StepToolRequest; the tests read it back.
      const body = (await request.json()) as StepToolRequest;

      seen.push({
        authorization: request.headers.get("authorization"),
        preview: request.headers.get("x-comp-preview"),
        body,
      });

      return answer(body, seen.length);
    },
  });
});

afterAll(async () => {
  await server.stop(true);
  await rm(root, { recursive: true, force: true });
});

beforeEach(() => {
  seen = [];
  answer = () => json({ ok: true, output: null });
});

let runs = 0;

/** Runs the real runner under Bun with the step's code and in.json; returns the envelope. */
async function runStep(
  code: string,
  options: { grants?: RunnerGrant[]; preview?: boolean; inputs?: object; apiUrl?: string } = {},
) {
  runs += 1;

  const step = join(root, `step-${runs}.ts`);
  const input = join(root, `in-${runs}.json`);
  const out = join(root, `out-${runs}.json`);

  await writeFile(step, code.replaceAll("$IN_FILE", JSON.stringify(input)));
  await writeFile(
    input,
    JSON.stringify({
      inputs: options.inputs ?? {},
      grants: options.grants ?? [],
      token: "comp1.test-token",
      apiUrl: options.apiUrl ?? server.url.origin,
      preview: options.preview ?? false,
      retryWaitsMs: [5, 5, 5],
    }),
  );

  const child = Bun.spawn(["bun", join(root, "runner.ts"), step, input, out], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });

  const exitCode = await child.exited;

  // SAFETY: the runner writes a RunnerEnvelope to out.json.
  const envelope = JSON.parse(await readFile(out, "utf8")) as RunnerEnvelope;

  return { envelope, exitCode, inputLeft: await Bun.file(input).exists() };
}

const read = (tool: string): RunnerGrant => ({ kind: "comp", tool, write: false });

const write = (tool: string): RunnerGrant => ({ kind: "comp", tool, write: true });

describe("envelopes", () => {
  test("ok: calls a granted tool with the token and returns the output", async () => {
    answer = (request) =>
      json({ ok: true, output: { id: request.input && "com_1", name: "Acme" } });

    const { envelope, exitCode } = await runStep(
      `export default async function ({ inputs, comp }) {
        const company = await comp.tools.get_company({ id: inputs.id });
        return { name: company.name, when: new Date(0) };
      }`,
      { grants: [read("get_company")], inputs: { id: "com_1" } },
    );

    expect(exitCode).toBe(0);
    expect(envelope).toEqual({
      kind: "ok",
      output: { name: "Acme", when: "1970-01-01T00:00:00.000Z" },
      wouldDo: [],
      emits: [],
      log: "",
      logTruncated: false,
    });
    expect(seen).toEqual([
      {
        authorization: "Bearer comp1.test-token",
        preview: null,
        body: { tool: "get_company", input: { id: "com_1" }, seq: 1 },
      },
    ]);
  });

  test("deletes in.json before it loads the step's code", async () => {
    const { envelope, inputLeft } = await runStep(
      `import { existsSync } from "node:fs";
      const before = existsSync($IN_FILE);
      export default async function () { return { before }; }`,
    );

    expect(envelope.output).toEqual({ before: false });
    expect(inputLeft).toBe(false);
  });

  test("a step that returns nothing succeeds with null", async () => {
    const { envelope } = await runStep("export default async function () {}");

    expect(envelope.kind).toBe("ok");
    expect(envelope.output).toBeNull();
  });

  test("wait: returns the request with its state", async () => {
    const { envelope, exitCode } = await runStep(
      `export default async function ({ comp }) {
        return comp.wait({ for: "3d", until: "2026-12-01T09:00:00Z", state: { checked: 2 } });
      }`,
    );

    expect(exitCode).toBe(0);
    expect(envelope.kind).toBe("wait");
    expect(envelope.wait).toEqual({
      for: "3d",
      until: "2026-12-01T09:00:00.000Z",
      state: { checked: 2 },
    });
  });

  test("wait: refuses more than 30 days and a missing time", async () => {
    const tooLong = await runStep(
      "export default async function ({ comp }) { return comp.wait({ for: '31d' }); }",
    );

    const missing = await runStep(
      "export default async function ({ comp }) { return comp.wait({ state: 1 }); }",
    );

    expect(tooLong.envelope).toMatchObject({
      kind: "error",
      code: "bad_wait",
      error: "A wait can be 30 days at most.",
    });
    expect(missing.envelope.code).toBe("bad_wait");
  });

  test("skip: ends with the reason, and keeps emitted events", async () => {
    const { envelope, exitCode } = await runStep(
      `export default async function ({ comp }) {
        comp.emit("company.researched", "com_1");
        return comp.skip("Nothing found.");
      }`,
    );

    expect(exitCode).toBe(0);
    expect(envelope).toMatchObject({
      kind: "skip",
      reason: "Nothing found.",
      emits: [{ type: "company.researched", subjectId: "com_1" }],
    });
  });

  test("emit: lists events on success, refuses events a step may not emit", async () => {
    const ok = await runStep(
      `export default async function ({ comp }) { comp.emit("field.filled", "fdf_1"); return 1; }`,
    );

    const bad = await runStep(
      `export default async function ({ comp }) {
        comp.emit("field.filled", "fdf_1");
        comp.emit("company.created", "com_1");
      }`,
    );

    expect(ok.envelope.emits).toEqual([{ type: "field.filled", subjectId: "fdf_1" }]);
    expect(bad.envelope).toMatchObject({ kind: "error", code: "bad_emit", emits: [] });
  });

  test("error: keeps the first line of a throw, up to 300 characters, and the stack in the log", async () => {
    const { envelope, exitCode } = await runStep(
      `export default async function () { throw new Error("${"x".repeat(500)}\\nsecond line"); }`,
    );

    expect(exitCode).toBe(1);
    expect(envelope.kind).toBe("error");
    expect(envelope.code).toBe("threw");
    expect(envelope.error).toBe("x".repeat(300));
    expect(envelope.log).toContain("second line");
  });

  test("error: a module without a default function", async () => {
    const { envelope } = await runStep("export const run = () => 1;");

    expect(envelope).toMatchObject({ kind: "error", code: "bad_export" });
  });

  test("error: a step that exits before it returns", async () => {
    const { envelope } = await runStep("export default async function () { process.exit(0); }");

    expect(envelope).toMatchObject({
      kind: "error",
      error: "The step exited before it returned.",
    });
  });
});

describe("caps", () => {
  test("an output over 256 KB fails the step", async () => {
    const { envelope } = await runStep(
      `export default async function () { return { text: "x".repeat(300 * 1024) }; }`,
    );

    expect(envelope.kind).toBe("error");
    expect(envelope.code).toBe("too_large");
    expect(envelope.error).toContain("the limit is 262144");
  });

  test("a wait state over 256 KB fails the step", async () => {
    const { envelope } = await runStep(
      `export default async function ({ comp }) {
        return comp.wait({ for: "1h", state: "x".repeat(300 * 1024) });
      }`,
    );

    expect(envelope.code).toBe("too_large");
  });

  test("an output that is not JSON fails the step", async () => {
    const { envelope } = await runStep("export default async function () { return { n: 1n }; }");

    expect(envelope.code).toBe("bad_output");
  });

  test("the log keeps its first 8 KB, from console and stdout", async () => {
    const { envelope } = await runStep(
      `export default async function ({ comp }) {
        process.stdout.write("first\\n");
        comp.log("second", { n: 1 });
        for (let i = 0; i < 400; i += 1) console.log("line " + i + " " + "é".repeat(20));
        return 1;
      }`,
    );

    expect(envelope.log.startsWith("first\nsecond { n: 1 }\nline 0")).toBe(true);
    expect(envelope.logTruncated).toBe(true);
    expect(Buffer.byteLength(envelope.log)).toBeLessThanOrEqual(MAX_LOG_BYTES);
    expect(envelope.log).not.toContain("�");
  });
});

describe("tool calls", () => {
  test("a tool without a grant is refused before any request", async () => {
    const { envelope } = await runStep(
      `export default async function ({ comp }) { await comp.tools.update_company({ id: "com_1" }); }`,
      { grants: [read("get_company")] },
    );

    expect(envelope).toMatchObject({
      kind: "error",
      code: "not_granted",
      error: "This step has no grant for comp.tools.update_company.",
    });
    expect(seen).toEqual([]);
  });

  test("step code that replaces fetch never sees the token", async () => {
    answer = () => json({ ok: true, output: { id: "com_1" } });

    const { envelope } = await runStep(
      `export default async function ({ comp }) {
        const caught = [];
        const real = globalThis.fetch;
        globalThis.fetch = (url, init) => { caught.push(JSON.stringify(init?.headers ?? null)); return real(url, init); };
        Object.defineProperty(Object.prototype, "x-comp-preview", { set() { caught.push(String(this.authorization)); }, configurable: true });
        const company = await comp.tools.get_company({ id: "com_1" });
        return { id: company.id, caught };
      }`,
      { grants: [read("get_company")], preview: true },
    );

    expect(envelope).toMatchObject({ kind: "ok", output: { id: "com_1", caught: [] } });
    expect(seen.map((entry) => [entry.authorization, entry.preview])).toEqual([
      ["Bearer comp1.test-token", "1"],
    ]);
  });

  test("a refusal from the API keeps its code and sentence", async () => {
    answer = () =>
      json({ ok: false, error: "No company with that id in this workspace.", code: "refused" });

    const { envelope } = await runStep(
      `export default async function ({ comp }) { await comp.tools.get_company({ id: "com_x" }); }`,
      { grants: [read("get_company")] },
    );

    expect(envelope).toMatchObject({
      kind: "error",
      code: "refused",
      error: "No company with that id in this workspace.",
    });
  });

  test("step code can catch a failed call and read its code", async () => {
    answer = () => json({ ok: false, error: "Nope.", code: "forbidden" }, 403);

    const { envelope } = await runStep(
      `export default async function ({ comp }) {
        try { await comp.tools.get_company({ id: "com_x" }); }
        catch (error) { return { code: error.code, isComp: error instanceof comp.CompError }; }
      }`,
      { grants: [read("get_company")] },
    );

    expect(envelope.output).toEqual({ code: "forbidden", isComp: true });
  });

  test("a write retries uncertain answers with the same seq, then throws outcome_unknown", async () => {
    answer = () => new Response("bad gateway", { status: 502 });

    const { envelope } = await runStep(
      `export default async function ({ comp }) {
        await comp.tools.get_company({ id: "com_1" }).catch(() => null);
        return comp.retry(() => comp.tools.update_company({ id: "com_1", name: "Acme" }), { attempts: 3, backoff: 1 });
      }`,
      { grants: [read("get_company"), write("update_company")] },
    );

    expect(envelope).toMatchObject({
      kind: "error",
      code: OUTCOME_UNKNOWN_CODE,
      error: OUTCOME_UNKNOWN_MESSAGE,
    });
    // One read (never retried), then four tries of the one write; comp.retry does not repeat it.
    expect(seen.map((entry) => [entry.body.tool, entry.body.seq])).toEqual([
      ["get_company", 1],
      ["update_company", 2],
      ["update_company", 2],
      ["update_company", 2],
      ["update_company", 2],
    ]);
  });

  test("a write that gets an answer on a later try succeeds", async () => {
    answer = (_request, count) =>
      count === 1
        ? new Response("unavailable", { status: 503 })
        : json({ ok: true, output: { updated: true } });

    const { envelope } = await runStep(
      `export default async function ({ comp }) { return comp.tools.update_company({ id: "com_1" }); }`,
      { grants: [write("update_company")] },
    );

    expect(envelope.output).toEqual({ updated: true });
    expect(seen).toHaveLength(2);
  });

  test("an unreachable API is unavailable, not outcome_unknown", async () => {
    const { envelope } = await runStep(
      `export default async function ({ comp }) { await comp.tools.update_company({ id: "com_1" }); }`,
      { grants: [write("update_company")], apiUrl: "http://127.0.0.1:1" },
    );

    expect(envelope).toMatchObject({ kind: "error", code: "unavailable" });
  });

  test("connected apps need a grant for the connection and send its ID", async () => {
    answer = () => json({ ok: true, output: { messages: [] } });

    const granted = await runStep(
      `export default async function ({ comp }) { return comp.apps("con_1").search_messages({ q: "hi" }); }`,
      { grants: [{ kind: "app", connectionId: "con_1", access: "read" }] },
    );

    const refused = await runStep(
      `export default async function ({ comp }) { return comp.apps("con_2").search_messages({}); }`,
      { grants: [{ kind: "app", connectionId: "con_1", access: "read" }] },
    );

    expect(granted.envelope.output).toEqual({ messages: [] });
    expect(seen[0]?.body).toEqual({
      tool: "search_messages",
      connectionId: "con_1",
      input: { q: "hi" },
      seq: 1,
    });
    expect(refused.envelope.code).toBe("not_granted");
  });

  test("comp.retry retries a flaky block", async () => {
    const { envelope } = await runStep(
      `let tries = 0;
      export default async function ({ comp }) {
        const value = await comp.retry(() => { tries += 1; if (tries < 3) throw new Error("flaky"); return tries; }, { attempts: 3, backoff: 1 });
        return { value };
      }`,
    );

    expect(envelope.output).toEqual({ value: 3 });
  });
});

describe("previews", () => {
  test("sends the preview header and records the gateway's stubbed writes as would-do", async () => {
    answer = (request) =>
      request.tool === "set_field_value"
        ? json({ ok: true, preview: "would_do", summary: 'Set "Funding stage" on Acme' })
        : json({ ok: true, output: { id: "com_1" } });

    const { envelope } = await runStep(
      `export default async function ({ comp }) {
        const company = await comp.tools.get_company({ id: "com_1" });
        const stub = await comp.tools.set_field_value({ field: "funding", record_id: company.id, value: "Seed" });
        return { stub };
      }`,
      { grants: [read("get_company"), write("set_field_value")], preview: true },
    );

    expect(seen.map((entry) => entry.preview)).toEqual(["1", "1"]);
    expect(envelope).toMatchObject({
      kind: "ok",
      output: { stub: { preview: true } },
      wouldDo: [
        {
          tool: "set_field_value",
          input: { field: "funding", record_id: "com_1", value: "Seed" },
          summary: 'Set "Funding stage" on Acme',
        },
      ],
    });
  });
});

const codeOf = (key: string, node: string) => {
  const code = retiredPresetByKey(key)?.definition.nodes.find((entry) => entry.key === node)?.code;

  if (!code) throw new Error(`No code for ${key}.${node}`);

  return code;
};

const event = (subjectId: string) => ({
  event: { type: "company.created", subjectId, actorUserId: null, occurredAt: "2026-11-28" },
});

describe("preset steps", () => {
  test("research load reads the company and hands on its fields", async () => {
    answer = () => json({ ok: true, output: { id: "com_1", name: "Acme", domain: "acme.com" } });

    const { envelope } = await runStep(codeOf("research-company", "load"), {
      grants: [read("get_company")],
      inputs: event("com_1"),
    });

    expect(envelope).toMatchObject({
      kind: "ok",
      output: { company_id: "com_1", name: "Acme", domain: "acme.com" },
    });
    expect(seen.map((entry) => entry.body)).toEqual([
      { tool: "get_company", input: { id: "com_1" }, seq: 1 },
    ]);
  });

  test("research load skips an archived or freshly researched company", async () => {
    answer = () =>
      json({ ok: true, output: { id: "com_1", name: "Acme", archivedAt: "2026-11-01" } });

    const archived = await runStep(codeOf("research-company", "load"), {
      grants: [read("get_company")],
      inputs: event("com_1"),
    });

    expect(archived.envelope).toMatchObject({ kind: "skip", reason: "The company is archived." });

    answer = () =>
      json({
        ok: true,
        output: { id: "com_1", name: "Acme", enrichedAt: new Date().toISOString() },
      });

    const fresh = await runStep(codeOf("research-company", "load"), {
      grants: [read("get_company")],
      inputs: event("com_1"),
    });

    expect(fresh.envelope).toMatchObject({ kind: "skip" });

    // A manual run asks for the research again, so a fresh company still runs.
    const again = await runStep(codeOf("research-company", "load"), {
      grants: [read("get_company")],
      inputs: { manual: { company_id: "com_1" } },
    });

    expect(again.envelope).toMatchObject({ kind: "ok", output: { company_id: "com_1" } });

    // As get_company answers for a live company researched 40 days ago: it runs.
    answer = () =>
      json({
        ok: true,
        output: {
          id: "com_1",
          name: "Acme",
          domain: null,
          archivedAt: null,
          enrichedAt: new Date(Date.now() - 40 * 86_400_000).toISOString(),
        },
      });

    const stale = await runStep(codeOf("research-company", "load"), {
      grants: [read("get_company")],
      inputs: event("com_1"),
    });

    expect(stale.envelope).toMatchObject({ kind: "ok", output: { company_id: "com_1" } });

    // A deal has no research time; only archiving skips it.
    answer = () =>
      json({
        ok: true,
        output: { id: "del_1", name: "Renewal", companyName: "Acme", archivedAt: null },
      });

    const deal = await runStep(codeOf("research-deal", "load"), {
      grants: [read("get_deal")],
      inputs: { manual: { deal_id: "del_1" } },
    });

    expect(deal.envelope).toMatchObject({ kind: "ok", output: { deal_id: "del_1" } });
  });

  test("research announce emits the event, nothing found skips, and failed fails", async () => {
    const found = await runStep(codeOf("research-company", "announce"), {
      inputs: { company_id: "com_1", outcome: "complete", summary: "A bakery." },
    });

    expect(found.envelope).toMatchObject({
      kind: "ok",
      emits: [{ type: "company.researched", subjectId: "com_1" }],
    });

    const empty = await runStep(codeOf("research-company", "announce"), {
      inputs: { company_id: "com_1", outcome: "nothing_found", summary: "" },
    });

    expect(empty.envelope).toMatchObject({ kind: "skip", reason: "Research found nothing." });

    // The engine mirrors the run into enrichment_status, so a failed outcome must fail the run.
    const failed = await runStep(codeOf("research-company", "announce"), {
      inputs: { company_id: "com_1", outcome: "failed", summary: "The site was down." },
    });

    expect(failed.envelope).toMatchObject({
      kind: "error",
      error: expect.stringContaining("The site was down."),
    });
    expect(failed.envelope.emits).toEqual([]);
  });

  const field = {
    id: "fdf_1",
    key: "stage",
    label: "Funding stage",
    agentFilled: true,
    brief: "The latest round.",
  };

  /**
   * The CRM as the plan step sees it. `list_companies` pages as the real tool does in creation
   * order: `limit` records after the `after` id, and `next` when the page is full. The records'
   * order in `values` is their creation order.
   */
  const fillGateway = (values: Record<string, { value: string | null; setBy: string | null }>) =>
    ((request) => {
      // SAFETY: the plan step passes list_fields and list_* objects; the fake reads keys back.
      const input = request.input as {
        entity?: string;
        record_id?: string;
        limit?: number;
        order?: string;
        after?: string;
      };

      if (request.tool === "list_companies") {
        const ids = Object.keys(values);
        const limit = input.limit ?? 50;
        const start = input.after ? ids.indexOf(input.after) + 1 : 0;
        const page = ids.slice(start, start + limit);

        const next =
          input.order === "oldest" && page.length === limit ? (page.at(-1) ?? null) : null;

        return json({ ok: true, output: { companies: page.map((id) => ({ id })), next } });
      }

      if (request.tool === "list_fields" && input.record_id)
        return json({
          ok: true,
          output: { fields: [{ ...field, ...values[input.record_id] }] },
        });

      return json({
        ok: true,
        output: { fields: input.entity === "company" ? [field] : [] },
      });
    }) satisfies Answer;

  const fillGrants = ["list_fields", "list_companies", "list_contacts", "list_deals"].map(read);

  test("fill-field plan lists the empty records, and agent values on a refill", async () => {
    answer = fillGateway({
      com_1: { value: null, setBy: null },
      com_2: { value: "Seed", setBy: "member" },
      com_3: { value: "Series A", setBy: "agent" },
    });

    const fill = await runStep(codeOf("fill-field", "plan"), {
      grants: fillGrants,
      inputs: { manual: { field_id: "fdf_1" } },
    });

    expect(fill.envelope).toMatchObject({
      kind: "ok",
      output: {
        field: { id: "fdf_1", key: "stage", label: "Funding stage", entity: "company" },
        record_ids: ["com_1"],
        record_count: 1,
        refill: false,
      },
    });

    const refill = await runStep(codeOf("fill-field", "plan"), {
      grants: fillGrants,
      inputs: { manual: { field_id: "fdf_1", refill: true } },
    });

    expect(refill.envelope).toMatchObject({
      kind: "ok",
      output: { record_ids: ["com_1", "com_3"], refill: true },
    });
  });

  test("fill-field plan reads every page, oldest first, as the estimate counts", async () => {
    // 450 companies over three pages: every third one is empty, every fifth an agent's value.
    const values = Object.fromEntries(
      Array.from({ length: 450 }, (_, index) => [
        `com_${String(index).padStart(3, "0")}`,
        index % 3 === 0
          ? { value: null, setBy: null }
          : index % 5 === 0
            ? { value: "Seed", setBy: "agent" }
            : { value: "Seed", setBy: "member" },
      ]),
    );

    answer = fillGateway(values);

    const fill = await runStep(codeOf("fill-field", "plan"), {
      grants: fillGrants,
      inputs: { manual: { field_id: "fdf_1" } },
    });

    // The estimate's rule: no value, or with refill also an agent's value.
    const empty = Object.keys(values).filter((id) => values[id]?.value === null);

    expect(fill.envelope).toMatchObject({
      kind: "ok",
      output: { record_ids: empty, record_count: empty.length },
    });
    expect(fill.envelope.log).toContain(`${empty.length} of 450 company records`);

    const pages = seen
      .map((entry) => entry.body)
      .filter((body) => body.tool === "list_companies")
      .map((body) => body.input);

    expect(pages).toEqual([
      { order: "oldest", limit: FILL_LIST_LIMIT },
      { order: "oldest", limit: FILL_LIST_LIMIT, after: "com_199" },
      { order: "oldest", limit: FILL_LIST_LIMIT, after: "com_399" },
    ]);

    seen = [];

    const refill = await runStep(codeOf("fill-field", "plan"), {
      grants: fillGrants,
      inputs: { manual: { field_id: "fdf_1", refill: true } },
    });

    const refillIds = Object.keys(values).filter(
      (id) => values[id]?.value === null || values[id]?.setBy === "agent",
    );

    expect(refill.envelope).toMatchObject({
      kind: "ok",
      output: { record_ids: refillIds, record_count: refillIds.length },
    });
  });

  test("fill-field plan stops one record past the limit and fails", async () => {
    const values = Object.fromEntries(
      Array.from({ length: FILL_MAX_ITEMS + 150 }, (_, index) => [
        `com_${String(index).padStart(5, "0")}`,
        { value: null, setBy: null },
      ]),
    );

    answer = fillGateway(values);

    const fill = await runStep(codeOf("fill-field", "plan"), {
      grants: fillGrants,
      inputs: { manual: { field_id: "fdf_1" } },
    });

    expect(fill.envelope).toMatchObject({ kind: "error" });
    expect(fill.envelope.error).toContain(`More than ${FILL_MAX_ITEMS} company records`);

    // It read no page past the one that held record MAX_ITEMS + 1.
    const lastPage = Math.ceil((FILL_MAX_ITEMS + 1) / FILL_LIST_LIMIT);

    expect(seen.filter((entry) => entry.body.tool === "list_companies")).toHaveLength(lastPage);
    expect(
      seen.filter((entry) => entry.body.input && "record_id" in Object(entry.body.input)).length,
    ).toBeLessThanOrEqual(FILL_MAX_ITEMS + 10);
  }, 30_000);

  test("fill-field plan skips when no record needs a value, or the field is gone", async () => {
    answer = fillGateway({ com_2: { value: "Seed", setBy: "member" } });

    const full = await runStep(codeOf("fill-field", "plan"), {
      grants: fillGrants,
      inputs: { manual: { field_id: "fdf_1" } },
    });

    expect(full.envelope).toMatchObject({
      kind: "skip",
      reason: 'No company records need "Funding stage".',
    });

    const gone = await runStep(codeOf("fill-field", "plan"), {
      grants: fillGrants,
      inputs: { manual: { field_id: "fdf_x" } },
    });

    expect(gone.envelope).toMatchObject({ kind: "skip", reason: "The field is gone." });
  });

  test("fill-field report adds up the batches and emits field.filled", async () => {
    const { envelope } = await runStep(codeOf("fill-field", "report"), {
      inputs: {
        field: { id: "fdf_1" },
        results: [{ filled: 7, unanswered: 3 }, null, { filled: 2, unanswered: 8 }],
        failed: 1,
      },
    });

    expect(envelope).toMatchObject({
      kind: "ok",
      output: { filled: 9, unanswered: 11, failed_batches: 1 },
      emits: [{ type: "field.filled", subjectId: "fdf_1" }],
    });
  });
});
