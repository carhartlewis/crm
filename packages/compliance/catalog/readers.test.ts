import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { joinAicpa, SOC2_FDI } from "./aicpa.ts";
import { fixtureDir, STRM_HEADER, type StrmFixture, writeScf, writeStrm } from "./fixtures.ts";
import type { CatalogRelease } from "./rows.ts";
import {
  clampStrength,
  parseStrength,
  requirementName,
  requirementText,
  rigorOf,
  rowRelation,
} from "./rules.ts";
import { readScf } from "./scf.ts";
import { readStrm } from "./strm.ts";
import { RELEASE_ID, releaseVersions } from "./publish.ts";

let dir = "";

beforeAll(async () => {
  dir = await fixtureDir();
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const CONTROLS = new Set(["GOV-01", "GOV-02", "IAC-02", "IAC-04"]);

const PLACEHOLDER =
  "For specific requirement details, buy a licensed copy of the framework from its publisher.";

async function strm(fdi: string, fixture: StrmFixture) {
  const file = `strm/2026.3/scf-strm-${fdi}.xlsx`;
  const path = join(dir, `scf-strm-${fdi}.xlsx`);

  await writeStrm(path, fixture);

  return readStrm(path, file, { scfVersion: "2026.3", controls: CONTROLS });
}

describe("data rules (6.3)", () => {
  test("the placeholder sentence is never stored", () => {
    expect(requirementText(PLACEHOLDER)).toBeNull();
    expect(requirementText("")).toBeNull();
    expect(requirementText("Real text.")).toBe("Real text.");
    expect(requirementName("N/A")).toBeNull();
  });

  test("relationships, strengths and clamps", () => {
    expect(rowRelation("Subset Of")).toEqual({ kind: "link", relationship: "subset_of" });
    expect(rowRelation("No Relationship")).toEqual({ kind: "none" });
    expect(rowRelation("N/A")).toEqual({ kind: "drop" });
    expect(() => rowRelation("Superset Of")).toThrow("unknown STRM relationship");
    expect(parseStrength(" 5")).toBe(5);
    expect(parseStrength("8")).toBe(8);
    expect(() => parseStrength("")).toThrow();
    expect(() => parseStrength("11")).toThrow();
    expect(clampStrength("intersects_with", 10)).toBe(8);
    expect(clampStrength("subset_of", 5)).toBe(10);
    expect(clampStrength("equal", 5)).toBe(10);
    expect(clampStrength("intersects_with", 5)).toBe(5);
    expect(rigorOf("NIST 800-171")).toBeNull();
    expect(rigorOf("2")).toBe(2);
  });

  test("a release id names its versions and a revision", () => {
    expect(RELEASE_ID.test("scf-2026.3-strm-2026.3-r1")).toBe(true);
    expect(RELEASE_ID.test("scf-2026.3-strm-2026.3-r0")).toBe(false);

    // SAFETY: releaseVersions reads only the two version fields.
    const release = { scfVersion: "2026.3", strmVersion: "2026.3" } as CatalogRelease;

    expect(releaseVersions("scf-2026.3-strm-2026.3-r2", release)).toEqual({
      scfVersion: "2026.3",
      strmVersion: "2026.3",
    });
    expect(() => releaseVersions("scf-2026.2-strm-2026.3-r1", release)).toThrow();
  });
});

describe("STRM reader (6.2, 6.3)", () => {
  test("rows become requirements and links, with every trap of 6.3", async () => {
    const document = await strm("general-test-1", {
      rows: [
        ["1.1", "Scope", PLACEHOLDER, "Subset Of", "GOV-01", "5"],
        ["1.1", "Scope", PLACEHOLDER, "Intersects With", "IAC-02", 10],
        ["1.1", "Scope", PLACEHOLDER, "Intersects With", "IAC-02", 5],
        ["1.1(a)", "Scope detail", "The detail.", "No Relationship", "N/A", null],
        ["1.2", "Roles", "Roles are set.", "N/A", "N/A", null],
        ["", "Heading", "A heading.", "No Relationship", "N/A", null],
        ["1.1", "Scope (again)", "Another variant.", "Equal", "GOV-02", 10],
        ["1.1", "Scope", PLACEHOLDER, "Intersects With", "IAC-04", 3],
      ],
    });

    expect(document.requirements.map((row) => [row.id, row.sourceId, row.mapped])).toEqual([
      ["general-test-1:1.1", "1.1", true],
      ["general-test-1:1.1(a)", "1.1(a)", false],
      ["general-test-1:1.2", "1.2", false],
      ["general-test-1:", null, false],
      ["general-test-1:1.1:2", "1.1", true],
    ]);
    expect(document.requirements[0]).toMatchObject({
      name: "Scope",
      text: null,
      textSource: "strm",
    });
    expect(document.requirements[1]?.parentSourceId).toBe("1.1");
    expect(document.links).toEqual([
      {
        requirementId: "general-test-1:1.1",
        controlId: "GOV-01",
        relationship: "subset_of",
        strength: 10,
        notes: null,
      },
      {
        requirementId: "general-test-1:1.1",
        controlId: "IAC-02",
        relationship: "intersects_with",
        strength: 8,
        notes: null,
      },
      {
        requirementId: "general-test-1:1.1:2",
        controlId: "GOV-02",
        relationship: "equal",
        strength: 10,
        notes: null,
      },
      {
        requirementId: "general-test-1:1.1",
        controlId: "IAC-04",
        relationship: "intersects_with",
        strength: 3,
        notes: null,
      },
    ]);
    expect(document.stats).toEqual({
      rows: 8,
      requirements: 5,
      mapped: 2,
      controls: 4,
      equal: 1,
      subsetOf: 1,
      intersectsWith: 3,
      none: 2,
    });
    expect(document.droppedLinks).toBe(1);
    expect(document.duplicateLinks).toBe(1);
    expect(document.clamped).toBe(2);
    expect(document.placeholderTexts).toBe(4);
  });

  test("known header variants parse; an unknown header fails with file, sheet and row", async () => {
    const variant = [...STRM_HEADER];

    variant[0] = "FDE#";
    variant[2] = "Focal Document Element (FDE) Description▪";
    variant[10] = "Legecy SCF #";

    const parsed = await strm("general-test-2", {
      header: variant,
      rows: [["A", "Name", "Text", "Equal", "GOV-01", 10]],
    });

    expect(parsed.requirements).toHaveLength(1);

    const unknown = [...STRM_HEADER];

    unknown[8] = "Strength";

    await expect(
      strm("general-test-3", {
        header: unknown,
        rows: [["A", "Name", "Text", "Equal", "GOV-01", 10]],
      }),
    ).rejects.toThrow("strm/2026.3/scf-strm-general-test-3.xlsx:Mapping:row 5: unknown header");
  });

  test("an SCF # that the release lacks fails, naming the row", async () => {
    await expect(
      strm("general-test-4", { rows: [["A", "Name", "Text", "Equal", "ZZZ-99", 10]] }),
    ).rejects.toThrow('scf-strm-general-test-4.xlsx:Mapping:row 6: unknown SCF # "ZZZ-99"');
  });

  test("a file made for another SCF version fails", async () => {
    await expect(
      strm("general-test-5", {
        reference: "Secure Controls Framework (SCF) version 2025.4",
        rows: [["A", "Name", "Text", "Equal", "GOV-01", 10]],
      }),
    ).rejects.toThrow("not SCF 2026.3");
  });

  test("a date cell fails unless it is the one HIPAA cell", async () => {
    await expect(
      strm("general-test-6", {
        rows: [["A", "Name", "Text", "Equal", "GOV-01", 10]],
        cells: [["C6", new Date("2003-04-14T00:00:00.000Z")]],
      }),
    ).rejects.toThrow("date cell");
  });
});

describe("AICPA join (6.3)", () => {
  test("SOC 2 takes the AICPA name and text by FDE #", async () => {
    const document = await strm(SOC2_FDI, {
      rows: [
        ["CC6.1", "N/A", PLACEHOLDER, "Intersects With", "IAC-02", 5],
        ["CC6.1-POF1", "Identifies Assets", PLACEHOLDER, "Intersects With", "GOV-01", 5],
      ],
    });

    expect(document.requirements.map((row) => [row.name, row.text, row.parentSourceId])).toEqual([
      [null, null, null],
      ["Identifies Assets", null, "CC6.1"],
    ]);

    const joined = joinAicpa(document, [
      { id: "CC6.1", name: "Logical access", text: "The entity implements logical access." },
      { id: "CC6.1-POF1", name: "Identifies Assets", text: "The entity identifies assets." },
    ]);

    expect(joined.requirements.map((row) => [row.name, row.textSource])).toEqual([
      ["Logical access", "aicpa"],
      ["Identifies Assets", "aicpa"],
    ]);
  });

  test("an AICPA entry with no matching FDE #, or a requirement with no entry, fails", async () => {
    const document = await strm(`${SOC2_FDI}-copy`, {
      rows: [["CC6.1", "N/A", PLACEHOLDER, "Intersects With", "IAC-02", 5]],
    });

    const entry = { id: "CC6.1", name: "Logical access", text: "Text." };

    expect(() =>
      joinAicpa(document, [entry, { id: "CC9.9", name: "Unknown", text: "Text." }]),
    ).toThrow("no SOC 2 FDE # for CC9.9");
    expect(() => joinAicpa(document, [])).toThrow("no entry for CC6.1");
  });
});

describe("SCF reader (6.2, 6.3)", () => {
  test("reads every sheet by position", async () => {
    const path = join(dir, "scf-2026-3.xlsx");

    await writeScf(path);

    const scf = await readScf(path, "scf/2026.3/scf-2026-3.xlsx");

    expect(scf.scfVersion).toBe("2026.3");
    expect(scf.domains.map((domain) => [domain.code, domain.sort])).toEqual([
      ["GOV", 1],
      ["IAC", 2],
    ]);
    expect(scf.controls[0]).toMatchObject({
      id: "GOV-01",
      domainCode: "GOV",
      parentId: null,
      weight: 10,
      pptdf: "process",
      csfFunction: "govern",
      cadence: "annual",
      scrmTiers: [1, 3],
      compensatingIds: [],
      baselines: ["core_fundamentals"],
      orphaned: false,
      legacyIds: [],
    });
    expect(scf.controls[0]?.maturity).toHaveLength(6);
    expect(scf.controls[1]).toMatchObject({
      id: "GOV-01.1",
      parentId: "GOV-01",
      cadence: "semi_annual",
      compensatingIds: ["GOV-01"],
      legacyIds: ["GOV-01", "GOV-02"],
    });
    expect(scf.controls[2]?.orphaned).toBe(true);
    expect(scf.evidenceRequestControls).toEqual([
      { erlId: "E-GOV-01", controlId: "GOV-01" },
      { erlId: "E-GOV-01", controlId: "GOV-01.1" },
      { erlId: "E-GOV-02", controlId: "GOV-01.1" },
    ]);
    expect(
      scf.objectives.map((objective) => [objective.id, objective.rigor, objective.origins]),
    ).toEqual([
      ["GOV-01_A01", 1, ["SCF Created"]],
      ["IAC-02_A01", null, ["53A_R5_IA-02", "171A_3.5.1"]],
    ]);
  });

  test("merged risk groups carry down; unlikely links are not imported", async () => {
    const path = join(dir, "scf-2026-3-risks.xlsx");

    await writeScf(path);

    const scf = await readScf(path, "scf/2026.3/scf-2026-3.xlsx");

    expect(scf.risks.map((risk) => [risk.id, risk.grouping, risk.csfFunction])).toEqual([
      ["R-AC-1", "Access Control", "protect"],
      ["R-AC-2", "Access Control", "protect"],
    ]);
    expect(scf.threats.map((threat) => [threat.id, threat.kind])).toEqual([
      ["NT-1", "natural"],
      ["MT-1", "man_made"],
    ]);
    expect(scf.controlRisks).toEqual([
      { controlId: "GOV-01", riskId: "R-AC-1", likelihood: "likely" },
      { controlId: "GOV-01.1", riskId: "R-AC-1", likelihood: "possible" },
      { controlId: "GOV-01.1", riskId: "R-AC-2", likelihood: "possible" },
      { controlId: "IAC-02", riskId: "R-AC-2", likelihood: "likely" },
    ]);
    expect(scf.controlThreats).toEqual([
      { controlId: "GOV-01", threatId: "NT-1", likelihood: "possible" },
      { controlId: "GOV-01.1", threatId: "MT-1", likelihood: "likely" },
    ]);
  });

  test("aliases come from READ THIS only: renumbered, merged and deprecated controls", async () => {
    const path = join(dir, "scf-2026-3-aliases.xlsx");

    await writeScf(path);

    const scf = await readScf(path, "scf/2026.3/scf-2026-3.xlsx");

    expect(scf.aliases).toEqual([
      { legacyId: "GOV-09", controlId: "GOV-01.1", kind: "merged" },
      { legacyId: "GOV-01", controlId: "GOV-01.1", kind: "merged" },
      { legacyId: "GOV-02", controlId: "GOV-01.1", kind: "merged" },
      { legacyId: "IAC-02", controlId: "IAC-02", kind: "renumbered" },
    ]);
  });
});
