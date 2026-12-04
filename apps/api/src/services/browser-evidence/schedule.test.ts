import { describe, expect, test } from "bun:test";
import { decodeDefinition } from "@comp/workflows/definition";
import { FREQUENCY_CRON, planSchedule, type ScheduleFacts } from "./schedule.ts";

const facts = (patch: Partial<ScheduleFacts> = {}): ScheduleFacts => ({
  role: "admin",
  capture: { url: "https://admin.google.com/ac/users", evidenceId: "evd_1" },
  evidence: [{ id: "evd_1", name: "User access list", frequency: "quarterly" }],
  signins: [
    {
      id: "bsn_old",
      label: "Old Google",
      sites: ["google.com"],
      status: "needs_login",
      ownerUserId: "u2",
      lastUsedAt: new Date("2026-12-01T00:00:00Z"),
    },
    {
      id: "bsn_1",
      label: "Google Admin",
      sites: ["google.com"],
      status: "active",
      ownerUserId: "u2",
      lastUsedAt: null,
    },
    {
      id: "bsn_okta",
      label: "Okta",
      sites: ["okta.com"],
      status: "active",
      ownerUserId: "u1",
      lastUsedAt: null,
    },
  ],
  ...patch,
});

const input = { capture_id: "cap_1", evidence_id: "evd_1", expect_text: "Users" };

describe("planSchedule", () => {
  test("plans a quarterly workflow with the active sign-in that covers the page", () => {
    const plan = planSchedule(facts(), input, "u1");

    expect(plan.kind).toBe("create");

    if (plan.kind !== "create") return;

    expect(plan.signinId).toBe("bsn_1");
    expect(plan.cron).toBe(FREQUENCY_CRON.quarterly);
    expect(plan.cadence).toBe("every quarter");
    expect(plan.node.browser).toMatchObject({
      signinId: "bsn_1",
      evidenceId: "evd_1",
      url: "https://admin.google.com/ac/users",
      expectText: "Users",
      fullPage: true,
    });

    // The planned workflow is a valid definition.
    expect(
      decodeDefinition({
        nodes: [plan.node],
        edges: [{ from: "trigger", to: plan.node.key }],
        triggers: [
          { type: "schedule", schedule: { cron: plan.cron, timezone: "UTC" }, enabled: true },
        ],
        manual: null,
      }).ok,
    ).toBe(true);
  });

  test("with no sign-in for the site, the caller's own is made from the captured page", () => {
    expect(planSchedule(facts({ signins: [] }), input, "u1")).toEqual({
      kind: "new_signin",
      site: "google.com",
      signinUrl: "https://admin.google.com/ac/users",
    });
  });

  test("a member schedules with their own sign-in, and gets one when only others' exist", () => {
    expect(planSchedule(facts({ role: "member" }), input, "u1").kind).toBe("new_signin");
    expect(planSchedule(facts({ role: "member" }), input, "u2").kind).toBe("create");
  });

  test("refuses one-off evidence, another item's capture, and missing rows", () => {
    expect(
      planSchedule(
        facts({ evidence: [{ id: "evd_1", name: "Pentest", frequency: "once" }] }),
        input,
        "u1",
      ),
    ).toMatchObject({ kind: "refused" });
    expect(
      planSchedule(
        facts({ capture: { url: "https://admin.google.com/", evidenceId: "evd_2" } }),
        input,
        "u1",
      ),
    ).toMatchObject({ kind: "refused" });
    expect(planSchedule(facts({ capture: null }), input, "u1").kind).toBe("refused");
    expect(planSchedule(facts({ role: null }), input, "u1").kind).toBe("refused");
  });

  test("one workflow collects every recurring item the page proves, as often as the most frequent", () => {
    const plan = planSchedule(
      facts({
        evidence: [
          { id: "evd_1", name: "Authorized Personnel Access List", frequency: "yearly" },
          { id: "evd_2", name: "Privileged User Inventory", frequency: "quarterly" },
          { id: "evd_3", name: "Onboarding checklist", frequency: "once" },
        ],
      }),
      { ...input, also_evidence_ids: ["evd_2", "evd_3", "evd_1"] },
      "u1",
    );

    expect(plan).toMatchObject({
      kind: "create",
      name: "Collect Authorized Personnel Access List and 1 more",
      cron: FREQUENCY_CRON.quarterly,
      node: { browser: { evidenceId: "evd_1", alsoEvidenceIds: ["evd_2"] } },
    });
    expect(
      planSchedule(facts(), { ...input, also_evidence_ids: ["evd_missing"] }, "u1"),
    ).toMatchObject({ kind: "refused", message: "No evidence item with the id evd_missing." });
  });

  test("a named sign-in must cover the page", () => {
    expect(planSchedule(facts(), { ...input, signin_id: "bsn_okta" }, "u1").kind).toBe("refused");
  });
});
