import { describe, expect, test } from "bun:test";
import { type RescoreRequirement, rescoredRequirements } from "./rescore.ts";

/** Mapped and scored after structure edits (ADR 0067): live rows with a live link count. */

const row = (
  id: string,
  parentCode: string | null,
  options: Partial<Pick<RescoreRequirement, "live" | "linked">> = {},
): RescoreRequirement => ({
  id,
  code: id,
  catalogCode: null,
  parentCode,
  sort: Number(id.replaceAll(/\D/g, "")) || 0,
  live: options.live ?? true,
  linked: options.linked ?? true,
});

/** A SOC 2 criterion or point of focus, which hangs under its criterion. */
const soc2 = (code: string, linked = true): RescoreRequirement => ({
  id: code,
  code,
  catalogCode: code,
  parentCode: code.includes("-POF") ? code.slice(0, code.indexOf("-POF")) : null,
  sort: 0,
  live: true,
  linked,
});

/** A custom requirement added to SOC 2, which has no catalog code. */
const custom = (code: string, linked = true): RescoreRequirement => ({
  ...soc2(code, linked),
  catalogCode: null,
});

const byId = (rows: ReturnType<typeof rescoredRequirements>) =>
  Object.fromEntries(rows.map((r) => [r.id, { mapped: r.mapped, scored: r.scored }]));

describe("rescoredRequirements", () => {
  test("a leaf framework scores the mapped requirements no mapped requirement hangs under", () => {
    const result = rescoredRequirements(
      "leaf",
      [row("A1", null), row("A1.1", "A1"), row("A1.2", "A1", { linked: false }), row("B1", null)],
      [],
    );

    expect(byId(result)).toEqual({
      A1: { mapped: true, scored: false },
      "A1.1": { mapped: true, scored: true },
      "A1.2": { mapped: false, scored: false },
      B1: { mapped: true, scored: true },
    });
  });

  test("removing the only mapped child makes its parent score again", () => {
    const result = rescoredRequirements(
      "leaf",
      [row("A1", null), row("A1.1", "A1", { live: false })],
      [],
    );

    expect(byId(result)).toEqual({
      A1: { mapped: true, scored: true },
      "A1.1": { mapped: false, scored: false },
    });
  });

  test("a removed requirement is neither mapped nor scored, even with a link", () => {
    expect(byId(rescoredRequirements("leaf", [row("A1", null, { live: false })], []))).toEqual({
      A1: { mapped: false, scored: false },
    });
  });

  test("a parent is found among live requirements only, first in sort order", () => {
    // The removed `A1` is no parent, so `A1.1` stands alone and scores.
    const result = rescoredRequirements(
      "leaf",
      [row("A1", null, { live: false }), row("A1.1", "A1")],
      [],
    );

    expect(byId(result)["A1.1"]).toEqual({ mapped: true, scored: true });
  });

  test("a requirement whose parent code names itself scores as a leaf", () => {
    expect(byId(rescoredRequirements("leaf", [row("A1", "A1")], []))).toEqual({
      A1: { mapped: true, scored: true },
    });
  });

  test("SOC 2 scores the criteria of its profiles, never a point of focus", () => {
    const rows = [soc2("CC6.1"), soc2("CC6.1-POF1"), soc2("A1.2"), soc2("CC9.9", false)];

    expect(byId(rescoredRequirements("criterion", rows, ["security"]))).toEqual({
      "CC6.1": { mapped: true, scored: true },
      "CC6.1-POF1": { mapped: true, scored: false },
      "A1.2": { mapped: true, scored: false },
      "CC9.9": { mapped: false, scored: false },
    });

    expect(byId(rescoredRequirements("criterion", rows, ["availability"]))["A1.2"]).toEqual({
      mapped: true,
      scored: true,
    });
  });

  test("SOC 2 scores a catalog criterion by its catalog code after its code changes", () => {
    const rows = [
      { ...soc2("CC6.1"), code: "Logical access" },
      { ...soc2("CC6.1-POF1"), code: "LA-POF" },
      { ...soc2("A1.2"), code: "CC-AVAIL" },
    ];

    expect(byId(rescoredRequirements("criterion", rows, ["security"]))).toEqual({
      "CC6.1": { mapped: true, scored: true },
      "CC6.1-POF1": { mapped: true, scored: false },
      "A1.2": { mapped: true, scored: false },
    });
  });

  test("SOC 2 counts a mapped custom requirement whatever its code says", () => {
    const rows = [custom("AC-1"), custom("PHYS-1"), custom("A1-OURS"), custom("AC-2", false)];

    expect(byId(rescoredRequirements("criterion", rows, ["security"]))).toEqual({
      "AC-1": { mapped: true, scored: true },
      "PHYS-1": { mapped: true, scored: true },
      "A1-OURS": { mapped: true, scored: true },
      "AC-2": { mapped: false, scored: false },
    });
  });

  test("a leaf framework still finds parents by the codes they have now", () => {
    const rows = [
      { ...row("A1", null), code: "A-ONE" },
      row("A1.1", "A-ONE"),
      { ...row("B1", null), catalogCode: "B1" },
    ];

    expect(byId(rescoredRequirements("leaf", rows, []))).toEqual({
      A1: { mapped: true, scored: false },
      "A1.1": { mapped: true, scored: true },
      B1: { mapped: true, scored: true },
    });
  });
});
