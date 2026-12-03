import { describe, expect, test } from "bun:test";
import { AGENT_TOKEN_TTL_MS, mintAgentToken, verifyAgentToken } from "./agent-token.ts";

const secret = "s".repeat(40);
const claims = { userId: "user_1", workspaceId: "ws_1" };

describe("agent tokens", () => {
  test("a minted token verifies with the same secret until it expires", async () => {
    const token = await mintAgentToken(secret, claims, 1_000);

    expect(await verifyAgentToken(secret, token, 2_000)).toEqual(claims);
    expect(await verifyAgentToken(secret, token, 1_001 + AGENT_TOKEN_TTL_MS)).toBeNull();
  });

  test("carries what runs the turn and its record, for usage", async () => {
    const research = {
      ...claims,
      origin: "research" as const,
      record: { kind: "contact", id: "ctc_1" },
    };

    const token = await mintAgentToken(secret, research, 1_000);

    expect(await verifyAgentToken(secret, token, 2_000)).toEqual(research);
  });

  test("refuses another secret, an edited payload and other tokens", async () => {
    const token = await mintAgentToken(secret, claims, 1_000);
    const [prefix, payload, signature] = token.split(".");
    const forged = `${prefix}.${payload?.slice(0, -2)}AA.${signature}`;

    expect(await verifyAgentToken("t".repeat(40), token, 2_000)).toBeNull();
    expect(await verifyAgentToken(secret, forged, 2_000)).toBeNull();
    expect(await verifyAgentToken(secret, "eyJhbGciOi.jwt.token", 2_000)).toBeNull();
    expect(await verifyAgentToken(secret, "comp1.garbage", 2_000)).toBeNull();
  });
});

describe("step tokens", () => {
  const step = {
    ...claims,
    origin: "workflow" as const,
    step: {
      runId: "wfr_1",
      nodeKey: "load",
      itemIndex: 2,
      grants: [
        { kind: "comp" as const, tool: "get_company" },
        { kind: "app" as const, connectionId: "slack", access: "write" as const },
      ],
      preview: true,
    },
  };

  test("carry the run, step, item, grants and preview flag", async () => {
    const token = await mintAgentToken(secret, step, 1_000);

    expect(await verifyAgentToken(secret, token, 2_000)).toEqual(step);
  });

  test("carry the execution's attempt when it has one", async () => {
    const again = { ...step, step: { ...step.step, attempt: 3 } };
    const token = await mintAgentToken(secret, again, 1_000);

    expect((await verifyAgentToken(secret, token, 2_000))?.step?.attempt).toBe(3);
  });

  test("a plain step has no item", async () => {
    const plain = { ...step, step: { ...step.step, itemIndex: null } };
    const token = await mintAgentToken(secret, plain, 1_000);

    expect((await verifyAgentToken(secret, token, 2_000))?.step?.itemIndex).toBeNull();
  });

  test("live for the given time instead of the default", async () => {
    const token = await mintAgentToken(secret, step, 1_000, 6 * 60_000);

    expect(await verifyAgentToken(secret, token, 1_000 + AGENT_TOKEN_TTL_MS + 1)).not.toBeNull();
    expect(await verifyAgentToken(secret, token, 1_001 + 6 * 60_000)).toBeNull();
  });
});
