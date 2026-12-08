import { describe, expect, test } from "bun:test";
import {
  controlCredit,
  frameworkScore,
  linksByRequirement,
  requirementScore,
  type ScoredControl,
  type ScoredLink,
  type ScoredRequirement,
} from "./score.ts";

const control = (
  id: string,
  weight: number,
  status: string,
  evidence_status = "current",
  blocking_signals = 0,
): ScoredControl => ({ id, weight, status, evidence_status, blocking_signals });

const link = (
  requirement_id: string,
  control_id: string,
  strength: number,
  relationship = "intersects_with",
  removed_at: string | null = null,
): ScoredLink => ({ requirement_id, control_id, strength, relationship, removed_at });

const REMOVED = "2026-12-07T10:00:00Z";

const byId = (controls: readonly ScoredControl[]) => new Map(controls.map((row) => [row.id, row]));

describe("controlCredit", () => {
  test("follows the status, and a blocking signal caps it at a half", () => {
    expect(controlCredit(control("a", 10, "inherited"))).toBe(1);
    expect(controlCredit(control("a", 10, "implemented", "due_soon"))).toBe(1);
    expect(controlCredit(control("a", 10, "implemented", "none"))).toBe(0.5);
    expect(controlCredit(control("a", 10, "in_progress"))).toBe(0.5);
    expect(controlCredit(control("a", 10, "not_started"))).toBe(0);
    expect(controlCredit(control("a", 10, "not_applicable"))).toBeNull();
    expect(controlCredit(control("a", 10, "implemented", "current", 1))).toBe(0.5);
    expect(controlCredit(control("a", 10, "not_started", "current", 1))).toBe(0);
  });
});

describe("requirementScore", () => {
  test("CC6.2: one implemented, one in progress, one not started is a half", () => {
    const controls = [
      control("IAC-04", 10, "implemented"),
      control("IAC-04.1", 10, "in_progress"),
      control("IAC-12", 10, "not_started"),
    ];

    const links = controls.map((row) => link("cc6.2", row.id, 5));

    expect(requirementScore(links, byId(controls)).score).toBe(0.5);
  });

  // ISO 27001 A.5.15 (spec 7.4): IAC-02 and PES-02 are Subset Of anchors.
  const iac = [
    ["IAC-02", 10, 10, "subset_of"],
    ["IAC-06", 5, 9, "intersects_with"],
    ["IAC-08", 5, 10, "intersects_with"],
    ["IAC-10", 5, 10, "intersects_with"],
    ["IAC-12", 5, 10, "intersects_with"],
    ["IAC-30", 5, 10, "intersects_with"],
    ["IAC-32", 5, 9, "intersects_with"],
  ] as const;

  const pes = [
    ["PES-02", 10, 9, "subset_of"],
    ["PES-06", 5, 7, "intersects_with"],
    ["PES-07", 5, 9, "intersects_with"],
    ["PES-08", 5, 10, "intersects_with"],
    ["PES-10", 5, 10, "intersects_with"],
    ["PES-11", 5, 10, "intersects_with"],
  ] as const;

  const links = [...iac, ...pes].map(([id, strength, , relationship]) =>
    link("a.5.15", id, strength, relationship),
  );

  const withPes = (status: string, iac10 = "in_progress") =>
    byId([
      ...iac.map(([id, , weight]) => control(id, weight, id === "IAC-10" ? iac10 : "implemented")),
      ...pes.map(([id, , weight]) => control(id, weight, status)),
    ]);

  test("PES not started: 0.514, not met", () => {
    const result = requirementScore(links, withPes("not_started"));

    expect(result.score).toBeCloseTo(0.514, 3);
    expect(result.met).toBe(false);
  });

  test("PES inherited: 0.965 with both anchors at 1, met", () => {
    const result = requirementScore(links, withPes("inherited"));

    expect(result.score).toBeCloseTo(0.965, 3);
    expect(result.met).toBe(true);
  });

  test("PES not applicable: they leave the sums, 0.936, not met", () => {
    const result = requirementScore(links, withPes("not_applicable"));

    expect(result.score).toBeCloseTo(0.936, 3);
    expect(result.met).toBe(false);
  });

  test("PES not applicable and IAC-10 implemented: 1, met", () => {
    const result = requirementScore(links, withPes("not_applicable", "implemented"));

    expect(result.score).toBe(1);
    expect(result.met).toBe(true);
  });

  test("every control not applicable: the requirement is not applicable", () => {
    const controls = byId([control("x", 10, "not_applicable")]);

    expect(requirementScore([link("r", "x", 5)], controls).score).toBeNull();
  });
});

const requirement = (
  id: string,
  mapped = true,
  scored = true,
  removed_at: string | null = null,
): ScoredRequirement => ({ id, framework_id: "frm", mapped, scored, removed_at });

describe("frameworkScore", () => {
  test("weights requirements, and stays at 99 or under while one is not met", () => {
    const controls = byId([control("a", 10, "implemented"), control("b", 10, "in_progress")]);
    const links = linksByRequirement([link("r1", "a", 10, "equal"), link("r2", "b", 10, "equal")]);
    const score = frameworkScore([requirement("r1"), requirement("r2")], links, controls);

    expect(score).toEqual({ percent: 75, met: 1, scored: 2, unmapped: 0 });

    const almost = byId([control("a", 10, "implemented"), control("b", 10, "implemented", "none")]);

    expect(
      frameworkScore(
        [
          requirement("r1"),
          ...Array.from({ length: 98 }, () => requirement("r1")),
          requirement("r2"),
        ],
        links,
        almost,
      ).percent,
    ).toBe(99);
  });

  test("a control marked implemented scores in the same pass over the synced rows, and its proof raises it again", () => {
    const requirements = [requirement("r1"), requirement("r2")];
    const links = linksByRequirement([link("r1", "a", 10, "equal"), link("r2", "b", 10, "equal")]);
    const before = byId([control("a", 10, "not_started", "none"), control("b", 10, "implemented")]);

    // The member's optimistic write changes the row; the score reads it in the same render.
    const marked = byId([control("a", 10, "implemented", "none"), control("b", 10, "implemented")]);
    // The proof lands through sync: the control's evidence is current.
    const proved = byId([control("a", 10, "implemented"), control("b", 10, "implemented")]);

    const percents = [before, marked, proved].map(
      (controls) => frameworkScore(requirements, links, controls).percent,
    );

    expect(percents).toEqual([50, 75, 100]);
  });

  test("an empty scored set is null, never 0 or 100, and unmapped ones are counted apart", () => {
    const controls = byId([control("a", 10, "not_applicable")]);
    const links = linksByRequirement([link("r1", "a", 10)]);

    expect(
      frameworkScore([requirement("r1"), requirement("r2", false, false)], links, controls),
    ).toEqual({ percent: null, met: 0, scored: 0, unmapped: 1 });
  });

  // ADR 0067: removed rows leave the score, as the API's frameworkScoreIn skips them.
  test("a removed link counts for nothing, and the index leaves it out", () => {
    const controls = byId([control("a", 10, "implemented"), control("b", 10, "not_started")]);

    const links = [
      link("r1", "a", 10, "equal"),
      link("r1", "b", 10, "equal", REMOVED),
      link("r2", "b", 10, "equal", REMOVED),
    ];

    const index = linksByRequirement(links);

    expect(index.get("r1")?.map((row) => row.control_id)).toEqual(["a"]);
    expect(index.has("r2")).toBe(false);
    // Read directly, the removed link to a control not started still leaves the requirement met.
    expect(requirementScore(links.slice(0, 2), controls)).toMatchObject({ score: 1, met: true });
  });

  test("a removed requirement leaves the score and the unmapped count", () => {
    const controls = byId([control("a", 10, "implemented"), control("b", 10, "not_started")]);
    const links = linksByRequirement([link("r1", "a", 10, "equal"), link("r2", "b", 10, "equal")]);

    expect(
      frameworkScore(
        [
          requirement("r1"),
          requirement("r2", false, false, REMOVED),
          requirement("r3", false, false, REMOVED),
        ],
        links,
        controls,
      ),
    ).toEqual({ percent: 100, met: 1, scored: 1, unmapped: 0 });
  });

  test('a custom requirement with no live link is unmapped: "No control"', () => {
    const controls = byId([control("CUSTOM-1", 5, "implemented")]);
    const links = linksByRequirement([link("nw-1", "CUSTOM-1", 10, "equal")]);

    expect(
      frameworkScore([requirement("nw-1"), requirement("nw-2", false, false)], links, controls),
    ).toEqual({ percent: 100, met: 1, scored: 1, unmapped: 1 });
  });
});
