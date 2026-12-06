import { describe, expect, test } from "bun:test";
import { contract } from "@comp/core/db";
import { COMPLIANCE_SYNCED, complianceSync } from "./sync/compliance-shapes.ts";
import {
  companiesSync,
  connectionsSync,
  customConnectorsSync,
  memoryFactsSync,
  memorySourcesSync,
  policyWorkingCopySync,
  skillsSync,
  usageCostsSync,
  usageSync,
} from "./sync/record-shapes.ts";
import {
  electricRequestHeaders,
  electricUrlFor,
  privateCacheControl,
  proxyResponse,
  proxyResponseHeaders,
} from "./sync/electric-proxy.ts";
import {
  runIdOf,
  workflowRunItemsSync,
  workflowRunStepsSync,
  workflowRunsSync,
  workflowStepItemsSync,
  workflowStepRunsSync,
  workflowsSync,
  workflowTriggersSync,
  workflowVersionsSync,
} from "./sync/workflow-shapes.ts";

const electric = new URL("http://127.0.0.1:53000");

describe("electricUrlFor", () => {
  test("forwards protocol params and fixes table, where, params and secret on the server", () => {
    const client = new URLSearchParams({
      offset: "0_0",
      handle: "h-1",
      live: "true",
      cursor: "c-9",
      "cache-buster": "x",
      subset__limit: "10",
      // Everything below must never reach Electric from the client.
      table: "user",
      where: "true",
      "params[1]": "ws_other",
      columns: "id,email",
      replica: "full",
      secret: "guess",
      workspace: "ws_a",
      unknown: "1",
    });

    const url = electricUrlFor(electric, "s3cret", client, companiesSync("ws_a"));

    expect(url.origin + url.pathname).toBe("http://127.0.0.1:53000/v1/shape");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      offset: "0_0",
      handle: "h-1",
      live: "true",
      cursor: "c-9",
      "cache-buster": "x",
      subset__limit: "10",
      table: "company",
      where: "workspace_id = $1",
      "params[1]": "ws_a",
      secret: "s3cret",
    });
  });

  test("a repeated server key from the client cannot override the server value", () => {
    const client = new URLSearchParams([
      ["table", "user"],
      ["secret", "a"],
    ]);

    const url = electricUrlFor(electric, "s3cret", client, companiesSync("ws_a"));

    expect(url.searchParams.getAll("table")).toEqual(["company"]);
    expect(url.searchParams.getAll("secret")).toEqual(["s3cret"]);
  });

  test("the workspace id is a bound parameter, never part of the where clause", () => {
    const spec = companiesSync("ws_a' OR true --");

    expect(spec.where).toBe("workspace_id = $1");
    expect(spec.params).toEqual(["ws_a' OR true --"]);
  });
});

describe("electricRequestHeaders", () => {
  test("forwards only If-None-Match", () => {
    const headers = electricRequestHeaders(
      new Headers({ cookie: "session=1", "if-none-match": '"etag-1"', authorization: "x" }),
    );

    expect([...headers]).toEqual([["if-none-match", '"etag-1"']]);
  });
});

describe("privateCacheControl", () => {
  test("turns Electric's public caching into private browser caching", () => {
    expect(
      privateCacheControl("public, max-age=604800, s-maxage=3600, stale-while-revalidate=2629746"),
    ).toBe("private, max-age=604800, stale-while-revalidate=2629746");
    expect(privateCacheControl("public, max-age=5, stale-while-revalidate=5")).toBe(
      "private, max-age=5, stale-while-revalidate=5",
    );
    expect(privateCacheControl("no-store")).toBe("private, no-store");
    expect(privateCacheControl(null)).toBe("private, no-store");
  });
});

describe("proxyResponseHeaders", () => {
  test("keeps electric-* headers, type and etag; drops encoding, hop-by-hop and CORS", () => {
    const headers = proxyResponseHeaders(
      new Headers({
        "content-type": "application/json; charset=utf-8",
        "content-encoding": "gzip",
        "content-length": "123",
        "transfer-encoding": "chunked",
        connection: "keep-alive",
        etag: '"h:-1:0_0"',
        vary: "accept-encoding",
        "access-control-allow-origin": "*",
        "cache-control": "public, max-age=60",
        "electric-handle": "h-1",
        "electric-offset": "0_0",
        "electric-schema": "{}",
        "electric-up-to-date": "",
        "x-request-id": "r",
      }),
    );

    expect(Object.fromEntries(headers)).toEqual({
      "content-type": "application/json; charset=utf-8",
      etag: '"h:-1:0_0"',
      "cache-control": "private, max-age=60",
      vary: "Cookie",
      "electric-handle": "h-1",
      "electric-offset": "0_0",
      "electric-schema": "{}",
      "electric-up-to-date": "",
    });
  });
});

describe("proxyResponse", () => {
  test("passes Electric's status and body through", async () => {
    const response = proxyResponse(
      new Response('{"message":"must refetch"}', {
        status: 409,
        headers: { "content-type": "application/json", "electric-handle": "h-2" },
      }),
    );

    expect(response.status).toBe(409);
    expect(response.headers.get("electric-handle")).toBe("h-2");
    expect(await response.text()).toBe('{"message":"must refetch"}');
  });
});

/** The upstream query a spec produces for a client that sends nothing. */
const upstream = (spec: Parameters<typeof electricUrlFor>[3]) =>
  Object.fromEntries(electricUrlFor(electric, "s3cret", new URLSearchParams(), spec).searchParams);

describe("synced tables", () => {
  test("connections: the workspace's and the caller's own, and never their credentials", () => {
    const params = upstream(connectionsSync("ws_a", "user_1"));

    expect(params).toMatchObject({
      table: "connection",
      where: "workspace_id = $1 AND (user_id IS NULL OR user_id = $2)",
      "params[1]": "ws_a",
      "params[2]": "user_1",
    });
    expect(params["columns"]?.split(",")).not.toContain("credentials");
    expect(params["columns"]?.split(",")).toContain("id");
  });

  test("a client's columns cannot widen a fixed column list", () => {
    const client = new URLSearchParams({ columns: "id,credentials" });
    const url = electricUrlFor(electric, "s3cret", client, connectionsSync("ws_a", "user_1"));

    expect(url.searchParams.getAll("columns")).toEqual([
      (connectionsSync("ws_a", "user_1").columns ?? []).join(","),
    ]);
  });

  test("custom connectors and skills are per workspace; skill files stay on the server", () => {
    expect(upstream(customConnectorsSync("ws_a"))).toMatchObject({
      table: "custom_connector",
      where: "workspace_id = $1",
      "params[1]": "ws_a",
    });

    const skills = upstream(skillsSync("ws_a"));

    expect(skills).toMatchObject({
      table: "skill",
      where: "workspace_id = $1",
      "params[1]": "ws_a",
    });
    expect(skills["columns"]?.split(",")).not.toContain("files");
  });

  test("memory sources are per workspace, without the server's sync time", () => {
    const sources = upstream(memorySourcesSync("ws_a"));

    expect(sources).toMatchObject({
      table: "memory_source",
      where: "workspace_id = $1",
      "params[1]": "ws_a",
    });
    expect(sources["columns"]?.split(",")).toEqual([
      "id",
      "workspace_id",
      "company_id",
      "contact_id",
      "deal_id",
      "kind",
      "title",
      "summary",
      "status",
      "created_at",
      "updated_at",
    ]);
  });

  test("memory facts are per workspace, without the server's sync time", () => {
    const facts = upstream(memoryFactsSync("ws_a"));

    expect(facts).toMatchObject({
      table: "memory_fact",
      where: "workspace_id = $1",
      "params[1]": "ws_a",
    });
    expect(facts["columns"]?.split(",")).toEqual([
      "id",
      "workspace_id",
      "source_id",
      "company_id",
      "contact_id",
      "deal_id",
      "text",
      "is_static",
      "is_latest",
      "is_forgotten",
      "version",
      "created_at",
      "updated_at",
    ]);
  });
});

describe("usage shapes", () => {
  test("members see what lookups cost the workspace, never what they cost us", () => {
    const params = upstream(usageSync("ws_a"));

    expect(params).toMatchObject({ table: "usage_event", "params[1]": "ws_a" });
    expect(params["columns"]?.split(",")).toContain("price_micro");
    expect(params["columns"]?.split(",")).not.toContain("cost_micro");
    expect(params["columns"]?.split(",")).not.toContain("provider_call_id");
  });

  test("our cost syncs only to the workspace's owners and admins", () => {
    const params = upstream(usageCostsSync("ws_a", "user_1"));

    expect(params["where"]).toContain("role IN ('owner', 'admin')");
    expect(params).toMatchObject({ "params[1]": "ws_a", "params[2]": "user_1" });
    expect(params["columns"]).toBe("id,workspace_id,cost_micro");
  });
});

describe("workflow shapes", () => {
  test("each is one workspace's rows, bound as a parameter", () => {
    for (const spec of [
      workflowsSync("ws_a"),
      workflowTriggersSync("ws_a"),
      workflowRunsSync("ws_a"),
      workflowStepRunsSync("ws_a"),
      workflowStepItemsSync("ws_a"),
      workflowVersionsSync("ws_a"),
    ]) {
      expect(spec.where).toBe("workspace_id = $1");
      expect(spec.params).toEqual(["ws_a"]);
    }
  });

  test("leave out step code, inputs, outputs, logs and wait state", () => {
    expect(workflowsSync("ws_a").columns).not.toContain("draft_definition");
    expect(workflowRunsSync("ws_a").columns).not.toContain("input");

    for (const column of ["output", "resume_state", "log"])
      expect(workflowStepRunsSync("ws_a").columns).not.toContain(column);

    for (const column of ["items", "output"])
      expect(workflowStepItemsSync("ws_a").columns).not.toContain(column);

    for (const spec of [
      workflowsSync("ws_a"),
      workflowRunsSync("ws_a"),
      workflowStepRunsSync("ws_a"),
      workflowStepItemsSync("ws_a"),
    ])
      expect(spec.columns?.[0]).toBe("id");

    expect(workflowStepItemsSync("ws_a").columns).toEqual(
      expect.arrayContaining(["run_id", "node_key", "index", "status"]),
    );
    expect(workflowTriggersSync("ws_a").columns).toBeUndefined();
  });

  test("the workflow carries the draft without code (ADR 0042)", () => {
    expect(workflowsSync("ws_a").columns).toEqual(
      expect.arrayContaining(["draft_graph", "draft_problems", "draft_differs", "draft_revision"]),
    );
    expect(workflowsSync("ws_a").columns).not.toContain("draft_definition");
  });

  test("versions sync without their definitions", () => {
    const columns = workflowVersionsSync("ws_a").columns;

    expect(workflowVersionsSync("ws_a").table).toBe("workflow_version");
    expect(columns?.[0]).toBe("id");
    expect(columns).not.toContain("definition");
    expect(columns).toEqual(
      expect.arrayContaining(["workflow_id", "revision", "source", "published_by", "note"]),
    );
  });

  const run = "wfr_0123456789abcdefghijABCD";

  test("one run's steps and batches come with outputs, logs and wait state", () => {
    const steps = workflowRunStepsSync("ws_a", run);
    const items = workflowRunItemsSync("ws_a", run);

    expect(steps.table).toBe("workflow_step_run");
    expect(items.table).toBe("workflow_step_item");

    for (const spec of [steps, items]) {
      expect(spec.where).toBe("workspace_id = $1 AND run_id = $2");
      expect(spec.params).toEqual(["ws_a", run]);
      expect(spec.columns?.[0]).toBe("id");
    }

    expect(steps.columns).toEqual(expect.arrayContaining(["output", "log", "resume_state"]));
    expect(items.columns).toEqual(expect.arrayContaining(["items", "output"]));

    const params = upstream(steps);

    expect(params).toMatchObject({ "params[1]": "ws_a", "params[2]": run });
  });

  test("the run id comes from ?run= and must be a run id", () => {
    expect(runIdOf(new URLSearchParams({ run }))).toBe(run);
    expect(runIdOf(new URLSearchParams({ run: "1b4e28ba-2fa1-4d2b-883f-0016d3cca427" }))).toBe(
      "1b4e28ba-2fa1-4d2b-883f-0016d3cca427",
    );
    expect(runIdOf(new URLSearchParams())).toBeNull();
    expect(runIdOf(new URLSearchParams({ run: "wf_0123456789abcdefghijABCD" }))).toBeNull();
    expect(runIdOf(new URLSearchParams({ run: "wfr_x' OR 1=1 --" }))).toBeNull();
  });

  test("the run param never reaches Electric; the server binds it", () => {
    const url = electricUrlFor(
      electric,
      "s3cret",
      new URLSearchParams({ run: "wfr_other", offset: "-1" }),
      workflowRunStepsSync("ws_a", run),
    );

    expect(url.searchParams.get("run")).toBeNull();
    expect(url.searchParams.get("params[2]")).toBe(run);
  });
});

describe("compliance shapes", () => {
  /** The columns each entry leaves out (spec 5.5). Every other column syncs. */
  const NEVER_SYNCED = {
    requirement: ["text"],
    control: ["description", "question"],
    evidence: ["description"],
    evidence_proof: ["details", "file_key"],
    control_signal: ["proof_details"],
    person_check: ["details", "file_key"],
    policy_version: ["body"],
    vendor_document: ["file_key", "sha256", "extracted"],
    vendor_finding: ["details"],
    pentest_run: ["sandbox_id", "report_file_key"],
    pentest_finding: ["reproduction", "details"],
    device: ["token_hash", "previous_token_hash", "check_details"],
    browser_signin: ["sealed"],
  } satisfies Readonly<Record<string, readonly string[]>>;

  const hiddenOf = (table: string): readonly string[] =>
    Object.entries(NEVER_SYNCED).find(([name]) => name === table)?.[1] ?? [];

  const tables = contract.storage.namespaces.public.entries.table;

  const columnsOf = (table: string) => {
    const entry = Object.entries(tables).find(([name]) => name === table)?.[1];

    if (!entry) throw new Error(`no table ${table} in the contract`);

    return Object.keys(entry.columns).toSorted();
  };

  test("each is one workspace's rows of its table, bound as a parameter", () => {
    for (const entry of COMPLIANCE_SYNCED) {
      const spec = complianceSync(entry, "org_1");

      expect(spec.table).toBe(entry.table);
      expect(spec.where).toBe("workspace_id = $1");
      expect(spec.params).toEqual(["org_1"]);
      expect(columnsOf(entry.table)).toContain("workspace_id");
    }
  });

  test("send every column except those that never sync", () => {
    for (const entry of COMPLIANCE_SYNCED) {
      const hidden = hiddenOf(entry.table);
      const expected = columnsOf(entry.table).filter((column) => !hidden.includes(column));

      expect(hidden.length > 0).toBe(entry.columns !== undefined);
      expect([...(entry.columns ?? expected)].toSorted()).toEqual(expected);
    }
  });

  test("the catalog and the hub's own tables never sync", () => {
    const synced = new Set(COMPLIANCE_SYNCED.map((entry) => entry.table));

    for (const table of Object.keys(tables)) {
      if (table.startsWith("scf_")) expect(synced.has(table)).toBe(false);
    }

    for (const table of [
      "hub_delivery",
      "hub_listener_state",
      "policy_drift",
      "trust_center",
      "workflow_event",
    ]) {
      expect(synced.has(table)).toBe(false);
    }
  });

  test("the connection shape sends every column but the credentials", () => {
    const columns = connectionsSync("org_1", "user_1").columns ?? [];

    expect([...columns].toSorted()).toEqual(
      columnsOf("connection").filter((column) => column !== "credentials"),
    );
  });

  test("paths are unique", () => {
    const paths = COMPLIANCE_SYNCED.map((entry) => entry.path);

    expect(new Set(paths).size).toBe(paths.length);
  });
});

test("policy working copy binds the workspace, policy and base version", () => {
  const policy = "pol_" + "a".repeat(24);
  const base = "plv_" + "b".repeat(24);
  const params = new URLSearchParams({ policy, base, where: "true" });

  expect(policyWorkingCopySync("ws", params)).toEqual({
    table: "policy_working_copy",
    where:
      "policy_id = $2 AND base = $3 AND policy_id IN (SELECT id FROM policy WHERE workspace_id = $1)",
    params: ["ws", policy, base],
    columns: ["policy_id", "base", "revision", "body"],
  });
  params.delete("base");
  expect(policyWorkingCopySync("ws", params)).toBeNull();
  params.set("base", "new");
  expect(policyWorkingCopySync("ws", params)?.params).toEqual(["ws", policy, "new"]);
  params.set("policy", base);
  expect(policyWorkingCopySync("ws", params)).toBeNull();
});
