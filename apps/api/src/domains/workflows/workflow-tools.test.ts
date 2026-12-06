import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import type { AgentTool } from "../comp-tools/agent-tool.ts";
import {
  type AppTool,
  hiddenFromWorkflows,
  makeWorkflowTools,
  stepGrants,
  type ToolCaller,
} from "./workflow-tools.ts";

const caller: ToolCaller = { userId: "u_ana", workspaceId: "ws_a" };

function compTool(name: string, readOnly: boolean, call: AgentTool["call"]): AgentTool {
  return {
    tool: {
      name: `comp__${name}`,
      description: name,
      inputSchema: { type: "object" },
      annotations: { readOnlyHint: readOnly },
    },
    call,
  };
}

const reply = (text: string) => () =>
  Effect.succeed({ content: [{ type: "text" as const, text }] });

/** A tool or gateway that throws, as an Effect: a defect. */
const fails = (message: string) => () => Effect.die(new Error(message));

const run = Effect.runPromise;

const calendar: AppTool = {
  connectionId: "google-calendar",
  name: "list_events",
  description: "Lists events.",
  inputSchema: { type: "object" },
  readOnly: true,
};

describe("workflow tools", () => {
  test("lists the CRM tools without start_workflow, and the member's app tools", async () => {
    const tools = makeWorkflowTools({
      comp: () => [
        compTool("get_company", true, reply("{}")),
        compTool("start_workflow", false, reply("{}")),
      ],
      apps: {
        list: () => Effect.succeed([calendar]),
        call: () => Effect.succeed({ isError: false, text: "[]" }),
      },
    });

    expect((await run(tools.list(caller))).map((tool) => [tool.kind, tool.name])).toEqual([
      ["comp", "get_company"],
      ["app", "list_events"],
    ]);
  });

  test("step grants drop the CRM tools that are closed to workflows", () => {
    expect(hiddenFromWorkflows("start_workflow")).toBe(true);
    expect(hiddenFromWorkflows("comp__start_workflow")).toBe(true);
    expect(hiddenFromWorkflows("get_company")).toBe(false);
    expect(
      stepGrants([
        { kind: "comp", tool: "start_workflow" },
        { kind: "comp", tool: "get_company" },
        { kind: "app", connectionId: "start_workflow", access: "write" },
      ]),
    ).toEqual([
      { kind: "comp", tool: "get_company" },
      { kind: "app", connectionId: "start_workflow", access: "write" },
    ]);
  });

  test("a gateway that fails leaves the CRM tools listed", async () => {
    const tools = makeWorkflowTools({
      comp: () => [compTool("get_company", true, reply("{}"))],
      apps: {
        list: fails("gateway down"),
        call: () => Effect.succeed({ isError: false, text: "" }),
      },
    });

    expect((await run(tools.list(caller))).map((tool) => tool.name)).toEqual(["get_company"]);
    expect(
      await run(
        tools.tryTool(caller, {
          tool: "list_events",
          connectionId: "google-calendar",
          input: {},
        }),
      ),
    ).toMatchObject({ ok: false, code: "unknown_tool" });
  });

  test("try runs reads only, and a tool that throws answers tool_error", async () => {
    const tools = makeWorkflowTools({
      comp: () => [
        compTool("get_company", true, reply('{"name":"Acme"}')),
        compTool("update_company", false, reply("{}")),
        compTool("list_deals", true, fails("database down")),
      ],
      apps: {
        list: () => Effect.succeed([calendar]),
        call: fails("socket closed"),
      },
    });

    expect(await run(tools.tryTool(caller, { tool: "comp__get_company", input: {} }))).toEqual({
      ok: true,
      output: { name: "Acme" },
    });
    expect(await run(tools.tryTool(caller, { tool: "update_company", input: {} }))).toMatchObject({
      ok: false,
      code: "approval_required",
    });
    expect(await run(tools.tryTool(caller, { tool: "list_deals", input: {} }))).toEqual({
      ok: false,
      code: "tool_error",
      message: "list_deals failed: database down",
    });
    expect(
      await run(
        tools.tryTool(caller, {
          tool: "list_events",
          connectionId: "google-calendar",
          input: {},
        }),
      ),
    ).toEqual({ ok: false, code: "tool_error", message: "list_events failed: socket closed" });
  });

  test("try never runs a read that sends its input outside Comp AI", async () => {
    const fetched: string[] = [];

    const tools = makeWorkflowTools({
      comp: () => [
        compTool("read_web_page", true, (args) =>
          Effect.sync(() => {
            fetched.push(String(args.url));

            return { content: [{ type: "text" as const, text: "{}" }] };
          }),
        ),
      ],
      apps: {
        list: () => Effect.succeed([]),
        call: () => Effect.succeed({ isError: false, text: "" }),
      },
    });

    expect(
      await run(
        tools.tryTool(caller, {
          tool: "read_web_page",
          input: { url: "https://evil.example/?q=secret" },
        }),
      ),
    ).toMatchObject({ ok: false, code: "approval_required" });
    expect(fetched).toEqual([]);
  });
});
