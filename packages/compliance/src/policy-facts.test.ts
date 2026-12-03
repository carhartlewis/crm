import { describe, expect, test } from "bun:test";
import {
  decodePolicyFacts,
  observedHash,
  POLICY_FACTS,
  TOOL_OF_INTEGRATION,
} from "./policy-facts.ts";

describe("policy facts (9.4)", () => {
  test("a policy stores only the facts its text uses, each a tool key or none", () => {
    expect(decodePolicyFacts({})).toEqual({ ok: true, facts: {} });
    expect(decodePolicyFacts({ identity_provider: "okta", code_host: "none" })).toEqual({
      ok: true,
      facts: { identity_provider: "okta", code_host: "none" },
    });
  });

  test("an unknown fact, a tool that is not a key, or a value that is not text is refused", () => {
    expect(decodePolicyFacts({ vendor_type: "okta" }).ok).toBe(false);
    expect(decodePolicyFacts({ identity_provider: "Okta Inc." }).ok).toBe(false);
    expect(decodePolicyFacts({ ticketing: 3 }).ok).toBe(false);
    expect(decodePolicyFacts(null).ok).toBe(false);
  });

  test("each integration names one known fact and a valid tool key", () => {
    expect(TOOL_OF_INTEGRATION.get("okta")).toEqual({ fact: "identity_provider", tool: "okta" });
    expect(TOOL_OF_INTEGRATION.get("google-workspace")).toEqual({
      fact: "identity_provider",
      tool: "google-workspace",
    });

    for (const { fact, tool } of TOOL_OF_INTEGRATION.values()) {
      expect(POLICY_FACTS).toContain(fact);
      expect(decodePolicyFacts({ [fact]: tool }).ok).toBe(true);
    }

    const covered = new Set([...TOOL_OF_INTEGRATION.values()].map((entry) => entry.fact));

    expect([...covered].toSorted()).toEqual([...POLICY_FACTS].toSorted());
  });
});

describe("observedHash", () => {
  test("the same tools in any order give the same hash; another set gives another", () => {
    const hash = observedHash(["okta", "google-workspace"]);

    expect(hash).toMatch(/^[0-9a-f]{8}$/);
    expect(observedHash(["google-workspace", "okta", "okta"])).toBe(hash);
    expect(observedHash(["google-workspace"])).not.toBe(hash);
    expect(observedHash([])).not.toBe(observedHash(["none"]));
  });
});
