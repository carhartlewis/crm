import { describe, expect, test } from "bun:test";
import { agentTokenFits } from "./mcp-principal.ts";

const step = {
  runId: "wfr_1",
  nodeKey: "load",
  itemIndex: null,
  attempt: 1,
  grants: [],
  preview: false,
};

describe("agentTokenFits", () => {
  test("a chat token reaches the plain routes only", () => {
    expect(agentTokenFits({}, {})).toBe(true);
    expect(agentTokenFits({ agentOrigin: "workflow" }, {})).toBe(true);
    expect(agentTokenFits({}, { steps: true })).toBe(false);
    expect(agentTokenFits({}, { editor: true })).toBe(false);
  });

  test("a step token reaches the step gateway only", () => {
    expect(agentTokenFits({ step }, { steps: true })).toBe(true);
    expect(agentTokenFits({ step }, {})).toBe(false);
  });

  test("a workflow editor token reaches the editor routes only, never /api/mcp", () => {
    expect(agentTokenFits({ agentOrigin: "workflow-editor" }, { editor: true })).toBe(true);
    expect(agentTokenFits({ agentOrigin: "workflow-editor" }, {})).toBe(false);
    expect(agentTokenFits({ agentOrigin: "workflow-editor" }, { steps: true })).toBe(false);
  });
});
