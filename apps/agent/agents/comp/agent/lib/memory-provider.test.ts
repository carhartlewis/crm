import { describe, expect, test } from "bun:test";
import type { JevClient, JevResponse } from "@comp/memory/jev";
import { EMPTY_RECALL } from "@comp/memory/recall";
import type { CompMemory } from "./comp-memory.ts";
import { compMemoryProvider } from "./memory-provider.ts";
import type { TurnMessage } from "./turn-memory.ts";

function fakeMemory() {
  const calls: { method: string; input: unknown }[] = [];

  const memory: CompMemory = {
    recall: async () => ({
      ...EMPTY_RECALL,
      workspace: { name: "Roadrunner", profile: [], relevant: [] },
    }),
    companies: async () => [{ id: "c-acme", name: "Acme", domain: "acme.test" }],
    search: async (input) => {
      calls.push({ method: "search", input });

      return input.companyId === "c-acme"
        ? [{ factId: "old-1", text: "Acme uses Salesforce", companyId: "c-acme" }]
        : [];
    },
    remember: async (input) => {
      calls.push({ method: "remember", input });
    },
    forget: async () => {},
  };

  return { memory, calls };
}

const jev = (answers: JevResponse["answers"]): JevClient => ({
  decide: async () => ({ model: "test", answers }),
});

const turnContext = (messages: TurnMessage[], attributes: Record<string, string> = {}) =>
  // SAFETY: `turn.completed` reads only the user, `messages` and `abortSignal`, and this fake
  // gives all three; the rest of eve's context is never touched.
  ({
    session: {
      id: "sess_1:abc",
      auth: {
        current: {
          principalType: "user",
          principalId: "alice",
          attributes: { name: "Alice", ...attributes },
        },
      },
    },
    messages,
    abortSignal: new AbortController().signal,
  }) as never;

/** A provider whose Jev keeps every message, on the workspace. */
const keeper = (memory: CompMemory) =>
  compMemoryProvider({
    memoryFor: () => memory,
    jev: jev({
      sensitive: { type: "boolean", probability: 0.01 },
      lasting: { type: "boolean", probability: 0.95 },
      subject: { type: "choice", choice: "workspace", probability: 0.97 },
      known: { type: "boolean", probability: 0.1 },
      contradicts: { type: "choice", choice: "none", probability: 0.9 },
    }),
    log: () => {},
  });

describe("capture", () => {
  test("replaces the fact a member's message makes out of date, and never saves the chat", async () => {
    const { memory, calls } = fakeMemory();

    const provider = compMemoryProvider({
      memoryFor: () => memory,
      jev: jev({
        sensitive: { type: "boolean", probability: 0.01 },
        lasting: { type: "boolean", probability: 0.95 },
        subject: { type: "choice", choice: "c-acme", probability: 0.97 },
        known: { type: "boolean", probability: 0.1 },
        contradicts: { type: "choice", choice: "f1", probability: 0.9 },
      }),
      now: () => new Date("2026-11-26T10:00:00Z"),
      log: () => {},
    });

    await provider.capture?.["turn.completed"]?.(
      turnContext([{ role: "user", content: "Acme moved from Salesforce to HubSpot this month." }]),
    );

    expect(calls.map((call) => call.method)).toEqual(["search", "search", "search", "remember"]);
    expect(calls.find((call) => call.method === "remember")?.input).toEqual({
      kind: "agent_fact",
      text: 'On 2026-11-26, Alice said in a Comp AI chat: "Acme moved from Salesforce to HubSpot this month."',
      replaces: "old-1",
      companyId: "c-acme",
    });
  });

  test("keeps nothing from a turn Jev calls passing, or from any turn without Jev", async () => {
    const { memory, calls } = fakeMemory();

    const passing = compMemoryProvider({
      memoryFor: () => memory,
      jev: jev({
        sensitive: { type: "boolean", probability: 0.01 },
        lasting: { type: "boolean", probability: 0.2 },
        subject: { type: "choice", choice: "workspace", probability: 0.9 },
        known: { type: "boolean", probability: 0 },
        contradicts: { type: "choice", choice: "none", probability: 0.9 },
      }),
      log: () => {},
    });

    await passing.capture?.["turn.completed"]?.(
      turnContext([{ role: "user", content: "What do we know about Acme these days?" }]),
    );

    expect(calls.some((call) => call.method === "remember")).toBe(false);

    const { memory: other, calls: otherCalls } = fakeMemory();
    const off = compMemoryProvider({ memoryFor: () => other, jev: null, log: () => {} });

    await off.capture?.["turn.completed"]?.(
      turnContext([{ role: "user", content: "Acme moved from Salesforce to HubSpot." }]),
    );

    expect(otherCalls).toEqual([]);
  });

  test("a workflow preview's agent step saves nothing; a live run's step is judged as before", async () => {
    const step = [
      { role: "user", content: 'Research this company. Inputs: {"note":"Acme moved to HubSpot."}' },
    ] satisfies TurnMessage[];

    const workflow = { origin: "workflow", workflowRun: "wfr_1", workflowNode: "research" };

    const preview = fakeMemory();

    await keeper(preview.memory).capture?.["turn.completed"]?.(
      turnContext(step, { ...workflow, permissionMode: "plan" }),
    );

    expect(preview.calls).toEqual([]);

    const live = fakeMemory();

    await keeper(live.memory).capture?.["turn.completed"]?.(
      turnContext(step, { ...workflow, permissionMode: "auto" }),
    );

    expect(live.calls.some((call) => call.method === "remember")).toBe(true);
  });
});
