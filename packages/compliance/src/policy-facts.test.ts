import { describe, expect, test } from "bun:test";
import {
  type DriftTaskOp,
  decodePolicyFacts,
  driftChecks,
  isDrift,
  type ObservedTools,
  observedHash,
  observedToolsOf,
  onDomain,
  POLICY_FACTS,
  planDriftEvents,
  planPolicyDrift,
  type PolicyDriftTaskFacts,
  policyDriftRef,
  TOOL_OF_INTEGRATION,
  TOOL_OF_PROVIDER,
  toolName,
  websiteDomain,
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

const NOTHING: ObservedTools = {
  identity_provider: [],
  device_management: [],
  cloud_provider: [],
  code_host: [],
  ticketing: [],
};

describe("observedTools (9.4)", () => {
  test("active vendors and connections by integration, and members' sign-in providers", () => {
    expect(
      observedToolsOf({
        integrations: ["okta", "aws", "github", "aws", "slack", "custom:abc", "jira"],
        signInProviders: ["google", "credential"],
      }),
    ).toEqual({
      identity_provider: ["google-workspace", "okta"],
      device_management: [],
      cloud_provider: ["aws"],
      code_host: ["github"],
      ticketing: ["jira"],
    });
  });

  test("nothing seen gives an empty set for every fact", () => {
    expect(observedToolsOf({ integrations: [], signInProviders: [] })).toEqual(NOTHING);
  });

  test("each sign-in provider names an identity provider with a valid tool key", () => {
    for (const { fact, tool } of TOOL_OF_PROVIDER.values()) {
      expect(fact).toBe("identity_provider");
      expect(decodePolicyFacts({ [fact]: tool }).ok).toBe(true);
    }
  });

  test("the workspace domain comes from its website, and addresses match it or a subdomain", () => {
    expect(websiteDomain("https://www.acme.com/about")).toBe("acme.com");
    expect(websiteDomain("acme.co.uk")).toBe("acme.co.uk");
    expect(websiteDomain("localhost")).toBeNull();
    expect(websiteDomain("")).toBeNull();

    expect(onDomain("ada@acme.com", "acme.com")).toBe(true);
    expect(onDomain("ada@EU.Acme.com", "acme.com")).toBe(true);
    expect(onDomain("ada@notacme.com", "acme.com")).toBe(false);
    expect(onDomain("ada@gmail.com", "acme.com")).toBe(false);
    expect(onDomain("no-address", "acme.com")).toBe(false);
  });

  test("tools read by name", () => {
    expect(toolName("google-workspace")).toBe("Google Workspace");
    expect(toolName("some-tool")).toBe("some-tool");
  });
});

describe("drift (9.4)", () => {
  test("a fact drifts when the tools in use do not hold its value", () => {
    expect(isDrift("okta", ["google-workspace"])).toBe(true);
    expect(isDrift("okta", ["google-workspace", "okta"])).toBe(false);
    expect(isDrift("okta", ["okta"])).toBe(false);
    // `none` drifts once a tool is in use.
    expect(isDrift("none", ["jira"])).toBe(true);
    // Nothing seen is nothing known.
    expect(isDrift("okta", [])).toBe(false);
    expect(isDrift("none", [])).toBe(false);
  });

  test("only the facts a policy's text uses are checked", () => {
    const observed = { ...NOTHING, identity_provider: ["google-workspace"], code_host: ["github"] };

    const checks = driftChecks(
      [
        { id: "pol_a", facts: { identity_provider: "okta", code_host: "github" } },
        { id: "pol_b", facts: {} },
      ],
      observed,
    );

    expect(checks).toEqual([
      {
        policyId: "pol_a",
        fact: "identity_provider",
        value: "okta",
        observed: ["google-workspace"],
        hash: observedHash(["google-workspace"]),
        drift: true,
      },
      {
        policyId: "pol_a",
        fact: "code_host",
        value: "github",
        observed: ["github"],
        hash: observedHash(["github"]),
        drift: false,
      },
    ]);
  });

  test("Okta archived and Google Workspace added: one detection, keyed by the observed set", () => {
    const policies = [{ id: "pol_ac", facts: { identity_provider: "okta" } }];

    // Both vendors active: no drift.
    const before = driftChecks(policies, {
      ...NOTHING,
      identity_provider: ["google-workspace", "okta"],
    });

    expect(planDriftEvents(before, () => false)).toEqual([]);

    const after = driftChecks(policies, { ...NOTHING, identity_provider: ["google-workspace"] });
    const hash = observedHash(["google-workspace"]);

    expect(planDriftEvents(after, () => false)).toEqual([
      {
        type: "policy.drift_detected",
        policyId: "pol_ac",
        fact: "identity_provider",
        dedupeKey: `drift:pol_ac:identity_provider:${hash}`,
      },
    ]);

    // The same set gives the same key, so the outbox records it once.
    expect(planDriftEvents(after, () => true)).toEqual(planDriftEvents(after, () => false));
  });

  test("a fact that matches again resolves only an open drift", () => {
    const checks = driftChecks([{ id: "pol_ac", facts: { identity_provider: "okta" } }], {
      ...NOTHING,
      identity_provider: ["okta"],
    });

    expect(planDriftEvents(checks, () => false)).toEqual([]);
    expect(planDriftEvents(checks, () => true)).toEqual([
      {
        type: "policy.drift_resolved",
        policyId: "pol_ac",
        fact: "identity_provider",
        dedupeKey: `drift_resolved:pol_ac:identity_provider:${observedHash(["okta"])}`,
      },
    ]);
  });
});

describe("the Policy drift task rule (8.4.1)", () => {
  const detectedAt = new Date("2026-12-03T10:00:00Z");

  const facts = (overrides: Partial<PolicyDriftTaskFacts> = {}): PolicyDriftTaskFacts => ({
    trigger: "detected",
    fact: "identity_provider",
    policy: {
      id: "pol_ac",
      name: "Access Control Policy",
      status: "published",
      ownerUserId: "u_owner",
    },
    drifting: true,
    detectedAt,
    workspaceOwnerUserId: "u_ws",
    ...overrides,
  });

  test("a detected drift opens one task for the policy owner, due in 30 days", () => {
    expect(planPolicyDrift(facts())).toEqual([
      {
        op: "ensure",
        task: {
          rule: "policy_drift",
          subjectRef: "policy_drift:pol_ac:identity_provider",
          title: "Update Access Control Policy: its identity provider changed",
          closesWhen:
            "Closes when the policy matches the tools in use again, or when its drift draft is published or declined.",
          assigneeUserId: "u_owner",
          dueAt: new Date("2027-01-02T10:00:00Z"),
          priority: "normal",
          links: { policyId: "pol_ac" },
        },
      },
    ]);
  });

  test("a policy without an owner goes to the workspace owner", () => {
    const [op] = planPolicyDrift(
      facts({
        policy: {
          id: "pol_ac",
          name: "Access Control Policy",
          status: "published",
          ownerUserId: null,
        },
      }),
    );

    expect(op?.op === "ensure" ? op.task.assigneeUserId : null).toBe("u_ws");
  });

  test("resolved, decided, an archived policy or a drift since undone closes it", () => {
    const close: readonly DriftTaskOp[] = [
      {
        op: "close",
        rule: "policy_drift",
        subjectRef: policyDriftRef("pol_ac", "identity_provider"),
      },
    ];

    expect(planPolicyDrift(facts({ trigger: "resolved" }))).toEqual(close);
    expect(planPolicyDrift(facts({ trigger: "decided" }))).toEqual(close);
    expect(planPolicyDrift(facts({ drifting: false }))).toEqual(close);
    expect(
      planPolicyDrift(
        facts({
          policy: {
            id: "pol_ac",
            name: "Access Control Policy",
            status: "archived",
            ownerUserId: null,
          },
        }),
      ),
    ).toEqual(close);
    expect(planPolicyDrift(facts({ policy: null }))).toEqual([]);
  });

  test("each policy and fact has its own task", () => {
    expect(policyDriftRef("pol_ac", "identity_provider")).not.toBe(
      policyDriftRef("pol_ac", "code_host"),
    );
  });
});
