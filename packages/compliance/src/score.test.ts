import { describe, expect, test } from "bun:test";
import type { ControlEvidenceStatus, ControlStatus, Relationship } from "@comp/core/compliance";
import {
  controlCredit,
  frameworkScore,
  type LinkInput,
  requirementScore,
  scoreFramework,
  statusCredit,
} from "./score.ts";

const control = (
  status: ControlStatus,
  evidenceStatus: ControlEvidenceStatus = "current",
  blockingSignals = 0,
) => ({ status, evidenceStatus, blockingSignals });

const link = (
  weight: number,
  credit: number | null,
  relationship: Relationship = "intersects_with",
  strength = relationship === "intersects_with" ? 5 : 10,
): LinkInput => ({ relationship, strength, weight, credit });

describe("control credit (7.1)", () => {
  test("every row of the table", () => {
    expect(controlCredit(control("not_applicable"))).toBeNull();
    expect(controlCredit(control("inherited", "none"))).toBe(1);
    expect(controlCredit(control("implemented", "current"))).toBe(1);
    expect(controlCredit(control("implemented", "due_soon"))).toBe(1);
    expect(controlCredit(control("implemented", "incomplete"))).toBe(0.5);
    expect(controlCredit(control("implemented", "none"))).toBe(0.5);
    expect(controlCredit(control("in_progress"))).toBe(0.5);
    expect(controlCredit(control("not_started"))).toBe(0);
  });

  test("a blocking signal caps the credit at 0.5", () => {
    expect(controlCredit(control("implemented", "current", 1))).toBe(0.5);
    expect(controlCredit(control("inherited", "current", 2))).toBe(0.5);
    expect(controlCredit(control("in_progress", "current", 1))).toBe(0.5);
    expect(controlCredit(control("not_started", "current", 1))).toBe(0);
  });

  test("an acceptance removes the cap but never raises a control above its status credit", () => {
    // An accepted signal is not open and never blocks, so blocking_signals goes back to 0.
    expect(controlCredit(control("implemented", "current", 0))).toBe(1);
    expect(controlCredit(control("not_started", "current", 0))).toBe(0);
    expect(statusCredit(control("not_started"))).toBe(0);
  });
});

describe("requirement score (7.2)", () => {
  test("links to not-applicable controls leave the sums and the met rule", () => {
    const result = requirementScore([link(10, 1, "subset_of"), link(9, null, "subset_of")]);

    expect(result.score).toBe(1);
    expect(result.met).toBe(true);
    expect(result.weight).toBe(10);
  });

  test("every link not applicable makes the requirement not applicable", () => {
    expect(requirementScore([link(10, null), link(9, null)]).score).toBeNull();
    expect(requirementScore([]).score).toBeNull();
  });

  test("an Equal or Subset Of anchor below 1 keeps it unmet at any share", () => {
    const result = requirementScore([
      link(10, 0.5, "equal"),
      ...Array.from({ length: 30 }, () => link(10, 1)),
    ]);

    expect(result.score).toBeGreaterThan(0.95);
    expect(result.met).toBe(false);
  });

  test("a share of exactly 0.95 is met", () => {
    const result = requirementScore([
      ...Array.from({ length: 19 }, () => link(10, 1)),
      link(10, 0),
    ]);

    expect(result.score).toBeCloseTo(0.95, 12);
    expect(result.met).toBe(true);
  });
});

// The worked examples of 7.4. Weights match the 2026.3 rows (`catalog.test.ts` checks them).
const others = (weights: readonly number[]) => weights.map((weight) => link(weight, 1));
const repeat = (count: number, weight: number) => Array.from({ length: count }, () => weight);

/** CC6.1: 28 controls, weights summing to 266; CRY-09 (9) and NET-06.1 (9) not started. */
const cc61 = [...others([...repeat(22, 10), ...repeat(4, 7)]), link(9, 0), link(9, 0)];

/** CC7.2: 16 controls, Σk = 680; MON-16 (10) and NET-32 (8) not started, MON-26 (5) in progress. */
const cc72 = [
  ...others([...repeat(11, 9), ...repeat(2, 7)]),
  link(10, 0),
  link(8, 0),
  link(5, 0.5),
];

/** CC6.2: IAC-04, IAC-04.1 and IAC-12, all weight 10. */
const cc62 = (iac04: number) => [link(10, iac04), link(10, 0.5), link(10, 0)];

const soc2 = (iac04: number) =>
  [cc61, cc62(iac04), cc72].map((links) => ({ scored: true, mapped: true, links }));

describe("framework score (7.3) with the SOC 2 examples of 7.4", () => {
  test("the fixtures hold the stated sums", () => {
    expect(cc61).toHaveLength(28);
    expect(cc61.reduce((sum, item) => sum + item.weight, 0)).toBe(266);
    expect(cc72).toHaveLength(16);
    expect(cc72.reduce((sum, item) => sum + item.strength * item.weight, 0)).toBe(680);
  });

  test("three criteria score 0.932, 0.500 and 0.849, so 76% with 0 of 3 met", () => {
    expect(requirementScore(cc61).score).toBeCloseTo(1240 / 1330, 10);
    expect(requirementScore(cc62(1)).score).toBeCloseTo(0.5, 10);
    expect(requirementScore(cc72).score).toBeCloseTo(577.5 / 680, 10);

    const score = frameworkScore(soc2(1));

    expect(score.fraction).toBeCloseTo(0.761, 3);
    expect(score.percent).toBe(76);
    expect(score.met).toBe(0);
    expect(score.scored).toBe(3);
  });

  test("a blocking finding on IAC-04 drops the score to 70%", () => {
    const blocked = controlCredit(control("implemented", "current", 1));

    expect(blocked).toBe(0.5);
    expect(requirementScore(cc62(blocked ?? 0)).score).toBeCloseTo(1 / 3, 10);
    expect(frameworkScore(soc2(blocked ?? 0)).percent).toBe(70);
  });

  test("an acceptance stops the block and the score is 76% again; expiry brings back 70%", () => {
    const accepted = controlCredit(control("implemented", "current", 0));

    expect(frameworkScore(soc2(accepted ?? 0)).percent).toBe(76);

    const expired = controlCredit(control("implemented", "current", 1));

    expect(frameworkScore(soc2(expired ?? 0)).percent).toBe(70);
  });
});

const a515 = (pes: number | null, iac10 = 0.5) => [
  link(10, 1, "subset_of"),
  link(9, 1),
  link(10, 1),
  link(10, iac10),
  link(10, 1),
  link(10, 1),
  link(9, 1),
  link(9, pes, "subset_of"),
  link(7, pes),
  link(9, pes),
  link(10, pes),
  link(10, pes),
  link(10, pes),
];

describe("ISO 27001 Annex A 5.15 (7.4)", () => {
  // IAC-02 is a Subset Of anchor; IAC-10 is in progress; the PES credit varies.
  test("13 links with Σk = 710", () => {
    expect(a515(1)).toHaveLength(13);
    expect(a515(1).reduce((sum, item) => sum + item.strength * item.weight, 0)).toBe(710);
  });

  test("PES not started: 0.514, not met", () => {
    const result = requirementScore(a515(0));

    expect(result.score).toBeCloseTo(365 / 710, 10);
    expect(result.met).toBe(false);
  });

  test("PES inherited: 0.965 with both anchors at 1, met", () => {
    const result = requirementScore(a515(1));

    expect(result.score).toBeCloseTo(685 / 710, 10);
    expect(result.met).toBe(true);
  });

  test("PES not applicable: 0.936 on the IAC-02 anchor alone, not met", () => {
    const result = requirementScore(a515(null));

    expect(result.score).toBeCloseTo(365 / 390, 10);
    expect(result.met).toBe(false);
  });

  test("PES not applicable and IAC-10 implemented: 1.0, met", () => {
    const result = requirementScore(a515(null, 1));

    expect(result.score).toBe(1);
    expect(result.met).toBe(true);
  });

  test("every control not applicable: the requirement leaves the scored set", () => {
    const links = a515(null).map(
      (item): LinkInput => ({
        relationship: item.relationship,
        strength: item.strength,
        weight: item.weight,
        credit: null,
      }),
    );

    expect(requirementScore(links).score).toBeNull();
    expect(frameworkScore([{ scored: true, mapped: true, links }])).toEqual({
      percent: null,
      fraction: null,
      met: 0,
      scored: 0,
    });
  });
});

describe("framework score rules", () => {
  test("the score is at most 99 while any scored requirement is not met", () => {
    const met = { scored: true, mapped: true, links: [link(10, 1, "subset_of")] };

    const almost = {
      scored: true,
      mapped: true,
      links: [...Array.from({ length: 99 }, () => link(10, 1)), link(10, 0.5, "subset_of")],
    };

    const score = frameworkScore([...Array.from({ length: 50 }, () => met), almost]);

    expect(score.fraction).toBeGreaterThan(0.995);
    expect(score.percent).toBe(99);
    expect(frameworkScore([met, met]).percent).toBe(100);
  });

  test("an empty scored set gives null, not 0 and not 100", () => {
    expect(frameworkScore([]).percent).toBeNull();
    expect(
      frameworkScore([
        { scored: false, mapped: true, links: [link(10, 1)] },
        { scored: true, mapped: false, links: [] },
      ]).percent,
    ).toBeNull();
  });

  test("unscored and unmapped requirements do not count", () => {
    const score = frameworkScore([
      { scored: true, mapped: true, links: [link(10, 1, "equal")] },
      { scored: false, mapped: true, links: [link(10, 0)] },
      { scored: true, mapped: false, links: [link(10, 0)] },
    ]);

    expect(score).toEqual({ percent: 100, fraction: 1, met: 1, scored: 1 });
  });

  test("requirements weigh by their heaviest applicable control", () => {
    const score = frameworkScore([
      { scored: true, mapped: true, links: [link(10, 1)] },
      { scored: true, mapped: true, links: [link(2, 0)] },
    ]);

    expect(score.fraction).toBeCloseTo(10 / 12, 10);
  });

  test("scoreFramework joins synced rows", () => {
    const score = scoreFramework({
      requirements: [
        { id: "r1", scored: true, mapped: true },
        { id: "r2", scored: true, mapped: true },
      ],
      links: [
        { requirementId: "r1", controlId: "c1", relationship: "subset_of", strength: 10 },
        { requirementId: "r2", controlId: "c2", relationship: "intersects_with", strength: 5 },
        { requirementId: "r2", controlId: "gone", relationship: "intersects_with", strength: 5 },
      ],
      controls: [
        { id: "c1", weight: 10, ...control("implemented", "current") },
        { id: "c2", weight: 10, ...control("in_progress") },
      ],
    });

    expect(score.fraction).toBeCloseTo(0.75, 10);
    expect(score.percent).toBe(75);
    expect(score.met).toBe(1);
  });
});
