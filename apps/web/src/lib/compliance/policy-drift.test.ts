import { describe, expect, test } from "bun:test";
import {
  driftDraftLine,
  driftedFacts,
  driftFactOf,
  driftLines,
  observedTools,
  toolName,
} from "./policy-drift.ts";

const task = (subject_ref: string | null, status = "open", archived_at: string | null = null) => ({
  subject_ref,
  status,
  archived_at,
});

describe("policy drift on the sheet", () => {
  test("reads the fact from the policy's own drift tasks only", () => {
    expect(driftFactOf("policy_drift:pol_1:identity_provider", "pol_1")).toBe("identity_provider");
    expect(driftFactOf("policy_drift:pol_2:identity_provider", "pol_1")).toBeNull();
    expect(driftFactOf("policy_drift:pol_1:favourite_colour", "pol_1")).toBeNull();
    expect(driftFactOf("policy_review:pol_1", "pol_1")).toBeNull();
    expect(driftFactOf(null, "pol_1")).toBeNull();
  });

  test("a fact drifts while its task is open; a closed or archived task ends it", () => {
    const tasks = [
      task("policy_drift:pol_1:ticketing"),
      task("policy_drift:pol_1:identity_provider", "in_progress"),
      task("policy_drift:pol_1:code_host", "done"),
      task("policy_drift:pol_1:cloud_provider", "open", "2026-12-01T00:00:00Z"),
      task("policy_drift:pol_1:ticketing"),
    ];

    expect(driftedFacts(tasks, "pol_1")).toEqual(["identity_provider", "ticketing"]);
    expect(driftedFacts(tasks, "pol_2")).toEqual([]);
  });

  test("observes tools from active vendors and workspace connections", () => {
    const observed = observedTools(
      [
        { integration: "okta", status: "archived" },
        { integration: "google-workspace", status: "active" },
        { integration: "github", status: "in_review" },
        { integration: "t3-code", status: "active" },
        { integration: null, status: "active" },
      ],
      [
        { integration: "aws", user_id: null },
        { integration: "linear", user_id: "usr_1" },
      ],
    );

    expect(Object.fromEntries(observed)).toEqual({
      identity_provider: ["google-workspace"],
      code_host: ["github"],
      cloud_provider: ["aws"],
    });
  });

  test("Okta archived, Google Workspace added: the policy names Okta, Google Workspace is in use", () => {
    const observed = observedTools(
      [
        { integration: "okta", status: "archived" },
        { integration: "google-workspace", status: "active" },
      ],
      [],
    );

    expect(driftLines({ identity_provider: "okta" }, ["identity_provider"], observed)).toEqual([
      {
        fact: "identity_provider",
        label: "Identity provider",
        stated: "Okta",
        observed: ["Google Workspace"],
      },
    ]);
    expect(driftLines({}, ["ticketing"], observed)).toEqual([
      { fact: "ticketing", label: "Ticketing", stated: null, observed: [] },
    ]);
  });

  test("names tools as their makers write them", () => {
    expect(toolName("okta")).toBe("Okta");
    expect(toolName("google-workspace")).toBe("Google Workspace");
    expect(toolName("microsoft-entra")).toBe("Microsoft Entra ID");
    expect(toolName("some-new-tool")).toBe("Some New Tool");
  });

  test("a drift draft says which tool it moves from and to", () => {
    const policy = { facts: { identity_provider: "okta" } };

    expect(
      driftDraftLine(policy, {
        source: "drift",
        drift_fact: "identity_provider",
        facts: { identity_provider: "google-workspace" },
      }),
    ).toBe("Drafted for drift: Okta → Google Workspace");

    expect(
      driftDraftLine(policy, { source: "drift", drift_fact: "identity_provider", facts: {} }),
    ).toBe("Drafted for drift: identity provider");

    expect(driftDraftLine(policy, { source: "member", drift_fact: null, facts: {} })).toBeNull();
  });
});
