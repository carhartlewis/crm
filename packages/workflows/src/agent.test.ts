import { describe, expect, test } from "bun:test";
import { agentOperationId, agentOutputSchema, checkAgentResult, renderAgentTask } from "./agent.ts";

const returns = [
  { name: "filled", type: "number", description: "Records filled." },
  { name: "summary", type: "string", description: "" },
  { name: "done", type: "boolean", description: "" },
  { name: "on", type: "date", description: "" },
] as const;

describe("renderAgentTask", () => {
  test("puts markers in the task and the values beside it", () => {
    const rendered = renderAgentTask(
      'Fill "{{inputs.field.label}}" on these {{ inputs.field.entity }} records: {{items}}. Again: {{inputs.field.label}}. {{inputs.missing}}',
      { field: { label: "Funding stage", entity: "company" } },
      ["com_1", "com_2"],
    );

    expect(rendered).toEqual({
      task: 'Fill "[input: field.label]" on these [input: field.entity] records: [items]. Again: [input: field.label]. {{inputs.missing}}',
      inputs: [
        { name: "field.label", value: "Funding stage" },
        { name: "field.entity", value: "company" },
      ],
      items: ["com_1", "com_2"],
    });
  });

  test("leaves {{items}} as written outside an each step", () => {
    expect(renderAgentTask("Do {{items}}", {}).task).toBe("Do {{items}}");
  });
});

const listReturn = [
  { name: "not_found", type: "list", description: "Record IDs with no answer." },
] as const;

describe("agent results", () => {
  test("builds one required field per return", () => {
    expect(agentOutputSchema(returns.slice(0, 1))).toEqual({
      type: "object",
      properties: { filled: { type: "number", description: "Records filled." } },
      required: ["filled"],
      additionalProperties: false,
    });
  });

  test("keeps only the declared fields of a valid result", () => {
    expect(
      checkAgentResult(returns, {
        filled: 3,
        summary: "ok",
        done: true,
        on: "2026-11-28",
        extra: 1,
      }),
    ).toEqual({ ok: true, output: { filled: 3, summary: "ok", done: true, on: "2026-11-28" } });
  });

  test("a list return is an array of text in the schema and in the check", () => {
    expect(agentOutputSchema(listReturn).properties).toEqual({
      not_found: {
        type: "array",
        items: { type: "string" },
        description: "Record IDs with no answer.",
      },
    });
    expect(checkAgentResult(listReturn, { not_found: ["com_1", "com_2"] })).toEqual({
      ok: true,
      output: { not_found: ["com_1", "com_2"] },
    });
    expect(checkAgentResult(listReturn, { not_found: [] })).toEqual({
      ok: true,
      output: { not_found: [] },
    });
    expect(checkAgentResult(listReturn, { not_found: "com_1" })).toEqual({
      ok: false,
      error: 'The agent\'s result has no list "not_found".',
    });
    expect(checkAgentResult(listReturn, { not_found: [1] })).toMatchObject({ ok: false });
  });

  test("names the field that is missing or of the wrong type", () => {
    expect(checkAgentResult(returns, { filled: "3" })).toEqual({
      ok: false,
      error: 'The agent\'s result has no number "filled".',
    });
    expect(checkAgentResult(returns, null)).toEqual({
      ok: false,
      error: "The agent returned no result.",
    });
  });
});

test("agentOperationId is eve's create-once key", () => {
  expect(agentOperationId("wfr_1", "research", 1)).toBe("wf:wfr_1:research:1");
  expect(agentOperationId("wfr_1", "fill", 2, 7)).toBe("wf:wfr_1:fill:7:2");
});
