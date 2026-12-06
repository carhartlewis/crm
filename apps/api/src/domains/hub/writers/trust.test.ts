import { describe, expect, test } from "bun:test";
import { type ClaimTarget, claimReason, planClaims, type StoredClaim } from "./trust-claims.ts";

/** `TrustWriter`'s rule and plan (spec 9.7): one claim per framework and linked control. */

const target = (
  frameworkId: string,
  controlId: string,
  controlState: string,
  frameworkStatus = "active",
): ClaimTarget => ({ frameworkId, frameworkStatus, controlId, controlState });

const stored = (
  id: string,
  frameworkId: string,
  controlId: string,
  reason: string,
): StoredClaim => ({ id, frameworkId, controlId, reason, eligible: reason === "passing" });

describe("claimReason", () => {
  test("only a passing control of an active framework is eligible", () => {
    expect(claimReason("active", "passing")).toBe("passing");
    expect(claimReason("active", "failing")).toBe("failing");
    expect(claimReason("active", "incomplete")).toBe("incomplete");
    expect(claimReason("active", "not_applicable")).toBe("not_applicable");
  });

  test("an accepted gap is not claimed", () => {
    expect(claimReason("active", "accepted")).toBe("incomplete");
  });

  test("an archived framework claims nothing, whatever the state", () => {
    expect(claimReason("archived", "passing")).toBe("framework_archived");
    expect(claimReason("archived", "failing")).toBe("framework_archived");
  });
});

describe("planClaims", () => {
  test("adds one claim per framework and control, once for a control two requirements link", () => {
    const plan = planClaims(
      [
        target("frm_a", "ctl_1", "passing"),
        target("frm_a", "ctl_1", "passing"),
        target("frm_a", "ctl_2", "incomplete"),
        target("frm_b", "ctl_1", "passing"),
      ],
      [],
    );

    expect(plan).toEqual({
      inserts: [
        { frameworkId: "frm_a", controlId: "ctl_1", reason: "passing" },
        { frameworkId: "frm_a", controlId: "ctl_2", reason: "incomplete" },
        { frameworkId: "frm_b", controlId: "ctl_1", reason: "passing" },
      ],
      updates: [],
      deletes: [],
      lost: [],
    });
  });

  test("a second plan over the stored result writes nothing", () => {
    const plan = planClaims(
      [target("frm_a", "ctl_1", "passing"), target("frm_a", "ctl_2", "failing")],
      [stored("tcl_1", "frm_a", "ctl_1", "passing"), stored("tcl_2", "frm_a", "ctl_2", "failing")],
    );

    expect(plan).toEqual({ inserts: [], updates: [], deletes: [], lost: [] });
  });

  test("an eligible claim that stops passing is lost; one that was not eligible is not", () => {
    const plan = planClaims(
      [target("frm_a", "ctl_1", "failing"), target("frm_a", "ctl_2", "failing")],
      [
        stored("tcl_1", "frm_a", "ctl_1", "passing"),
        stored("tcl_2", "frm_a", "ctl_2", "incomplete"),
      ],
    );

    expect(plan.updates).toEqual([
      { id: "tcl_1", reason: "failing" },
      { id: "tcl_2", reason: "failing" },
    ]);
    expect(plan.lost.map((claim) => claim.id)).toEqual(["tcl_1"]);
  });

  test("a claim that passes again is won back, not lost", () => {
    const plan = planClaims(
      [target("frm_a", "ctl_1", "passing")],
      [stored("tcl_1", "frm_a", "ctl_1", "failing")],
    );

    expect(plan.updates).toEqual([{ id: "tcl_1", reason: "passing" }]);
    expect(plan.lost).toEqual([]);
  });

  test("archiving a framework loses its eligible claims and keeps the rows", () => {
    const plan = planClaims(
      [
        target("frm_a", "ctl_1", "passing", "archived"),
        target("frm_a", "ctl_2", "incomplete", "archived"),
      ],
      [
        stored("tcl_1", "frm_a", "ctl_1", "passing"),
        stored("tcl_2", "frm_a", "ctl_2", "incomplete"),
      ],
    );

    expect(plan.updates).toEqual([
      { id: "tcl_1", reason: "framework_archived" },
      { id: "tcl_2", reason: "framework_archived" },
    ]);
    expect(plan.lost.map((claim) => claim.id)).toEqual(["tcl_1"]);
    expect(plan.deletes).toEqual([]);
  });

  test("a claim whose framework no longer links the control goes", () => {
    const plan = planClaims([], [stored("tcl_1", "frm_a", "ctl_1", "passing")]);

    expect(plan.deletes).toEqual(["tcl_1"]);
  });
});
