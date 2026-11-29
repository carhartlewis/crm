import { describe, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { ApprovalStatus } from "eve/tools/approval";
import { z } from "zod";

/**
 * The tool files as eve loads them. Each chat is bound to one workflow, so no model-facing tool
 * may take a workflow ID (spec 6): the workflow comes from the API's proxy.
 */
const TOOLS_DIR = join(import.meta.dir, "..", "tools");

const EDITOR_TOOLS = [
  "check_step",
  "edit_workflow",
  "get_run",
  "get_workflow",
  "list_tools",
  "pause_workflow",
  "preview_run",
  "publish_artifact",
  "publish_workflow",
  "read_step",
  "read_website_source",
  "rename",
  "resume_workflow",
  "save_website_source",
  "set_event_trigger",
  "set_manual_input",
  "set_schedule",
  "try_tool",
];

/** The part of an approval context the policies read. */
interface PolicyContext {
  readonly session: { readonly auth: { readonly current: null } };
  readonly callId: string;
  readonly toolInput: { readonly note: string };
}

interface LoadedTool {
  readonly description: string;
  readonly inputSchema: z.ZodType;
  readonly approval?: { readonly request: (ctx: PolicyContext) => Promise<ApprovalStatus> };
}

async function loadTools() {
  const files = (await readdir(TOOLS_DIR)).filter((file) => file.endsWith(".ts"));

  const entries = await Promise.all(
    files.map(async (file) => {
      const module: { default: LoadedTool } = await import(join(TOOLS_DIR, file));

      return [file.replace(/\.ts$/, ""), module.default] as const;
    }),
  );

  return new Map(entries);
}

/** Every property name in a tool's input JSON Schema: each `"name":` key in its JSON text. */
function propertyNames(schema: z.ZodType) {
  const text = JSON.stringify(z.toJSONSchema(schema, { io: "input" }));

  return [...text.matchAll(/"([^"\\]+)":/g)].map((match) => match[1] ?? "");
}

describe("the editor's tools", () => {
  test("every tool the spec lists is there, plus the engine's run_step", async () => {
    const tools = await loadTools();

    expect([...tools.keys()].toSorted()).toEqual([...EDITOR_TOOLS, "run_step"].toSorted());
  });

  test("no tool takes a workflow ID", async () => {
    for (const [name, tool] of await loadTools()) {
      if (name === "run_step") continue;

      const names = propertyNames(tool.inputSchema);

      expect({ name, ids: names.filter((key) => /workflow/i.test(key)) }).toEqual({
        name,
        ids: [],
      });
      expect(tool.description.length).toBeGreaterThan(40);
    }
  });

  test("publish, pause and resume ask first; the others do not", async () => {
    const tools = await loadTools();

    for (const name of EDITOR_TOOLS) {
      const asks = ["publish_workflow", "pause_workflow", "resume_workflow"].includes(name);

      expect({ name, asks: tools.get(name)?.approval !== undefined }).toEqual({ name, asks });
    }
  });

  test("a turn with no workflow is refused before any dialog opens", async () => {
    const tools = await loadTools();

    const statuses = await Promise.all(
      ["publish_workflow", "pause_workflow", "resume_workflow"].map((name) =>
        tools.get(name)?.approval?.request({
          session: { auth: { current: null } },
          callId: `call_${name}`,
          toolInput: { note: "First." },
        }),
      ),
    );

    for (const status of statuses) {
      expect(status).toMatchObject({ type: "denied", reason: expect.stringContaining("workflow") });
    }
  });
});
