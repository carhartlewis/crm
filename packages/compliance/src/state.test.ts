import { describe, expect, test } from "bun:test";
import {
  acceptedUntil,
  addDays,
  addMonths,
  controlEvidence,
  controlState,
  deriveControl,
  evidenceState,
  isCountingCheck,
  isCountingProof,
  memberProofValidUntil,
  signalCounts,
  signalProofValidUntil,
} from "./state.ts";

const now = new Date("2026-12-03T12:00:00.000Z");
const days = (count: number) => addDays(now, count);

const proof = (validUntil: Date | null, revokedAt: Date | null = null) => ({
  revokedAt,
  validUntil,
});

describe("counting proofs and checks (7.0)", () => {
  test("a proof counts when not revoked and not past its valid_until", () => {
    expect(isCountingProof(proof(null), now)).toBe(true);
    expect(isCountingProof(proof(days(1)), now)).toBe(true);
    expect(isCountingProof(proof(now), now)).toBe(false);
    expect(isCountingProof(proof(days(1), days(-1)), now)).toBe(false);
  });

  test("a check counts when passed or exempt and not past its valid_until", () => {
    expect(isCountingCheck({ status: "passed", validUntil: null }, now)).toBe(true);
    expect(isCountingCheck({ status: "exempt", validUntil: days(3) }, now)).toBe(true);
    expect(isCountingCheck({ status: "passed", validUntil: days(-3) }, now)).toBe(false);
    expect(isCountingCheck({ status: "pending", validUntil: null }, now)).toBe(false);
    expect(isCountingCheck({ status: "failed", validUntil: null }, now)).toBe(false);
    expect(isCountingCheck({ status: "expired", validUntil: null }, now)).toBe(false);
  });

  test("a member proof lasts one frequency period; a signal proof its draft or the cadence", () => {
    const collected = new Date("2026-01-31T00:00:00.000Z");

    expect(memberProofValidUntil(collected, "once")).toBeNull();
    expect(memberProofValidUntil(collected, "monthly")?.toISOString()).toBe(
      "2026-02-28T00:00:00.000Z",
    );
    expect(memberProofValidUntil(collected, "yearly")?.toISOString()).toBe(
      "2027-01-31T00:00:00.000Z",
    );
    expect(signalProofValidUntil(days(5), now, "annual")).toEqual(days(5));
    expect(signalProofValidUntil(null, now, "quarterly")).toEqual(addMonths(now, 3));
    expect(signalProofValidUntil(null, now, null)).toBeNull();
  });
});

describe("evidence status and valid_until (7.0)", () => {
  test("no proof that is not revoked: none", () => {
    expect(evidenceState([], "yearly", now)).toEqual({ status: "none", validUntil: null });
    expect(evidenceState([proof(days(90), days(-1))], "yearly", now)).toEqual({
      status: "none",
      validUntil: null,
    });
  });

  test("proofs that are not revoked but none counts: expired, at the latest valid_until", () => {
    expect(evidenceState([proof(days(-10)), proof(days(-2))], "yearly", now)).toEqual({
      status: "expired",
      validUntil: days(-2),
    });
  });

  test("a counting proof with no valid_until: current with none", () => {
    expect(evidenceState([proof(null), proof(days(5))], "once", now)).toEqual({
      status: "current",
      validUntil: null,
    });
  });

  test("inside the window of the frequency: due_soon", () => {
    expect(evidenceState([proof(days(30))], "yearly", now)).toEqual({
      status: "due_soon",
      validUntil: days(30),
    });
    expect(evidenceState([proof(days(20))], "semi_annual", now).status).toBe("due_soon");
    expect(evidenceState([proof(days(14))], "quarterly", now).status).toBe("due_soon");
    expect(evidenceState([proof(days(7))], "monthly", now).status).toBe("due_soon");
  });

  test("otherwise current at the latest counting valid_until", () => {
    expect(
      evidenceState([proof(days(31)), proof(days(-5)), proof(days(40))], "yearly", now),
    ).toEqual({ status: "current", validUntil: days(40) });
    expect(evidenceState([proof(days(8))], "monthly", now).status).toBe("current");
    expect(evidenceState([proof(days(1))], "once", now).status).toBe("current");
  });
});

const item = (
  status: "current" | "due_soon" | "expired" | "none",
  validUntil: Date | null = null,
  applicable = true,
) => ({ status, validUntil, applicable });

describe("control evidence_status and evidence_due_at (7.0)", () => {
  test("no applicable item: current, because it needs no proof", () => {
    expect(controlEvidence([])).toEqual({ evidenceStatus: "current", evidenceDueAt: null });
    expect(controlEvidence([item("none", null, false)]).evidenceStatus).toBe("current");
  });

  test("every applicable item none: none", () => {
    expect(controlEvidence([item("none"), item("none"), item("current", days(9), false)])).toEqual({
      evidenceStatus: "none",
      evidenceDueAt: null,
    });
  });

  test("any item none or expired: incomplete", () => {
    expect(controlEvidence([item("current", days(90)), item("none")]).evidenceStatus).toBe(
      "incomplete",
    );
    expect(controlEvidence([item("current", days(90)), item("expired", days(-1))])).toEqual({
      evidenceStatus: "incomplete",
      evidenceDueAt: days(90),
    });
  });

  test("any item due soon: due_soon, due at the earliest current or due-soon expiry", () => {
    expect(controlEvidence([item("current", days(90)), item("due_soon", days(10))])).toEqual({
      evidenceStatus: "due_soon",
      evidenceDueAt: days(10),
    });
  });

  test("otherwise current", () => {
    expect(controlEvidence([item("current", days(90)), item("current", null)])).toEqual({
      evidenceStatus: "current",
      evidenceDueAt: days(90),
    });
  });
});

describe("signal counts and accepted_until (7.0)", () => {
  test("open signals fail; blocking ones are high or critical past fix-by; accepted never open", () => {
    const counts = signalCounts(
      [
        { outcome: "fail", severity: "critical", fixBy: days(-1) },
        { outcome: "fail", severity: "high", fixBy: now },
        { outcome: "fail", severity: "high", fixBy: days(1) },
        { outcome: "fail", severity: "medium", fixBy: days(-30) },
        { outcome: "fail", severity: "critical", fixBy: null },
        { outcome: "accepted", severity: "critical", fixBy: days(-30) },
        { outcome: "pass", severity: null, fixBy: null },
        { outcome: "void", severity: "high", fixBy: days(-30) },
      ],
      now,
    );

    expect(counts).toEqual({ openSignals: 5, blockingSignals: 2, acceptedSignals: 1 });
  });

  test("accepted_until is the latest live acceptance; revoked and expired ones do not count", () => {
    expect(
      acceptedUntil(
        [
          { expiresAt: days(30), revokedAt: null },
          { expiresAt: days(60), revokedAt: null },
          { expiresAt: days(90), revokedAt: days(-1) },
          { expiresAt: days(-1), revokedAt: null },
        ],
        now,
      ),
    ).toEqual(days(60));
    expect(acceptedUntil([{ expiresAt: now, revokedAt: null }], now)).toBeNull();
  });
});

describe("control state (7.0)", () => {
  const counts = { openSignals: 0, blockingSignals: 0, acceptedSignals: 0 };

  test("not applicable first", () => {
    expect(
      controlState({
        status: "not_applicable",
        evidenceStatus: "none",
        ...counts,
        blockingSignals: 3,
      }),
    ).toBe("not_applicable");
  });

  test("a blocking signal fails the control", () => {
    expect(
      controlState({
        status: "implemented",
        evidenceStatus: "current",
        openSignals: 1,
        blockingSignals: 1,
        acceptedSignals: 0,
      }),
    ).toBe("failing");
  });

  test("credit 1 with no open signal and an accepted one: accepted", () => {
    expect(
      controlState({
        status: "implemented",
        evidenceStatus: "current",
        ...counts,
        acceptedSignals: 1,
      }),
    ).toBe("accepted");
  });

  test("credit 1 with no open signal: passing", () => {
    expect(controlState({ status: "inherited", evidenceStatus: "none", ...counts })).toBe(
      "passing",
    );
    expect(controlState({ status: "implemented", evidenceStatus: "due_soon", ...counts })).toBe(
      "passing",
    );
  });

  test("otherwise incomplete, including a fail signal before its fix-by date", () => {
    expect(controlState({ status: "implemented", evidenceStatus: "incomplete", ...counts })).toBe(
      "incomplete",
    );
    expect(controlState({ status: "in_progress", evidenceStatus: "current", ...counts })).toBe(
      "incomplete",
    );
    expect(
      controlState({ status: "implemented", evidenceStatus: "current", ...counts, openSignals: 1 }),
    ).toBe("incomplete");
  });

  test("deriveControl writes every hub column from current rows", () => {
    expect(
      deriveControl(
        {
          status: "implemented",
          inScope: true,
          items: [{ applicable: true, status: "current", validUntil: days(100) }],
          signals: [{ outcome: "accepted", severity: "critical", fixBy: days(-3) }],
          acceptances: [{ expiresAt: days(45), revokedAt: null }],
        },
        now,
      ),
    ).toEqual({
      inScope: true,
      evidenceStatus: "current",
      evidenceDueAt: days(100),
      openSignals: 0,
      blockingSignals: 0,
      acceptedUntil: days(45),
      state: "accepted",
    });
  });
});
