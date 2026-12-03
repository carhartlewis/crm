import { describe, expect, test } from "bun:test";
import { RISK_ACCEPTANCE_CONTROL } from "../src/adapters/risk-acceptance.ts";
import { RISK_REGISTER_CONTROLS } from "../src/adapters/risk-register.ts";
import { VENDOR_CONTROLS } from "../src/adapters/vendor.ts";
import { WORKFORCE_CONTROLS } from "../src/adapters/workforce.ts";
import {
  displayCode,
  FRAMEWORKS,
  frameworkByKey,
  type ScoredInput,
  scoredRequirementIds,
  type SupportedFramework,
} from "../src/frameworks.ts";
import { requirementScore } from "../src/score.ts";
import { computeManifest, manifestSha256, readManifest, SOURCES_DIR } from "../src/sources.ts";
import { EXPECTED_2026_3 } from "./expected.ts";
import { formatLock, lockOf, readLock } from "./lock.ts";
import { buildRelease, frameworkControlCount, validateRelease } from "./release.ts";
import type { CatalogRelease } from "./rows.ts";

/**
 * The real 2026.3 files (spec 14, Catalog): the counts of 6.5, a stable lock, and the rows the
 * score examples and the adapters name. Skipped when the sources are not checked out.
 */

const hasSources = await Bun.file(new URL("manifest.json", SOURCES_DIR)).exists();
const TIMEOUT = 120_000;

let built: Promise<CatalogRelease> | null = null;

/** One build shared by the tests of this file. */
function loadRelease() {
  built ??= readManifest().then((manifest) => buildRelease(manifest, { log: () => {} }));

  return built;
}

function frameworkRows(release: CatalogRelease, framework: SupportedFramework) {
  return release.requirements
    .filter((row) => framework.fdis.includes(row.frameworkId))
    .map(
      (row): ScoredInput => ({
        id: row.id,
        code: displayCode(framework, row.frameworkId, row.sourceId ?? ""),
        parentId: row.parentSourceId === null ? null : `${row.frameworkId}:${row.parentSourceId}`,
        mapped: row.mapped,
      }),
    );
}

function frameworkOf(key: string) {
  const found = frameworkByKey(key);

  if (!found) throw new Error(`no framework ${key}`);

  return found;
}

const fdis = (...keys: string[]) => keys.flatMap((key) => frameworkOf(key).fdis);

describe.skipIf(!hasSources)("the 2026.3 catalog", () => {
  test(
    "the release validates against the counts of 5.1 and 6.5",
    async () => {
      expect(validateRelease(await loadRelease(), EXPECTED_2026_3)).toEqual([]);
    },
    TIMEOUT,
  );

  test(
    "two fresh imports give the same lock, and it matches the committed one",
    async () => {
      const manifest = await readManifest();
      const sha = manifestSha256(manifest);
      const again = await buildRelease(manifest, { log: () => {} });
      const lock = formatLock(lockOf(await loadRelease(), sha));

      expect(formatLock(lockOf(again, sha))).toBe(lock);
      expect(await computeManifest()).toEqual(manifest);

      const committed = await readLock();

      expect(committed && formatLock(committed)).toBe(lock);
    },
    TIMEOUT,
  );

  test("no requirement holds the placeholder sentence", async () => {
    const placeholder = (await loadRelease()).requirements.filter((row) =>
      row.text?.includes("buy a licensed copy"),
    );

    expect(placeholder).toEqual([]);
  });

  test("SOC 2: every requirement has its AICPA name and text", async () => {
    const current = await loadRelease();
    const soc2 = current.requirements.filter((row) => row.frameworkId === "general-aicpa-tsc-2017");

    expect(current.aicpa).toBe(true);
    expect(soc2).toHaveLength(400);
    expect(soc2.filter((row) => !(row.textSource === "aicpa" && row.name && row.text))).toEqual([]);
  });

  test("framework control counts: ISO 328, SOC 2 with ISO 506, all four 535", async () => {
    const current = await loadRelease();
    expect(frameworkControlCount(current, fdis("iso27001"))).toBe(328);
    expect(frameworkControlCount(current, fdis("soc2", "iso27001"))).toBe(506);
    expect(frameworkControlCount(current, fdis("soc2", "iso27001", "hipaa-security", "gdpr"))).toBe(
      535,
    );
  });

  test("every supported framework's focal documents are in the release, with links", async () => {
    const current = await loadRelease();

    for (const framework of FRAMEWORKS) {
      for (const fdi of framework.fdis) {
        expect(current.documents.find((document) => document.fdi === fdi)?.fdi).toBe(fdi);
        expect(current.requirements.some((row) => row.frameworkId === fdi)).toBe(true);
      }

      expect(frameworkControlCount(current, framework.fdis)).toBeGreaterThan(0);
    }
  });

  test("wave 2 parents: CSF subcategories under categories, Cyber Essentials items under areas, CMMC flat", async () => {
    const { requirements } = await loadRelease();

    const parentOf = (fdi: string, code: string) =>
      requirements.find((row) => row.frameworkId === fdi && row.sourceId === code)?.parentSourceId;

    expect(parentOf("general-nist-csf-2-0", "GV.OC-01")).toBe("GV.OC");
    expect(parentOf("general-nist-csf-2-0", "GV.OC")).toBe("GV");
    expect(parentOf("emea-gbr-cyber-essentials-requirements-3-3", "3-BP4-1")).toBe("3-BP4");
    expect(parentOf("emea-gbr-cyber-essentials-requirements-3-3", "2-BP1")).toBe("2");
    expect(parentOf("usa-federal-dow-cmmc-2-level-2", "ACL2.-3.1.1")).toBeNull();
    expect(parentOf("general-nist-800-53-r5-2", "AC-02(01)")).toBe("AC-02");
    expect(parentOf("general-iso-42001-2023", "A.6.2.5")).toBe("A.6.2");
  });

  test("SOC 2 reaches 288 controls through criteria rows", async () => {
    const criteria = new Set(
      (await loadRelease()).requirementControls
        .filter(
          (link) =>
            link.requirementId.startsWith("general-aicpa-tsc-2017:") &&
            !link.requirementId.includes("-POF"),
        )
        .map((link) => link.controlId),
    );

    expect(criteria.size).toBe(288);
  });

  test("scored sets: SOC 2 33 security or 69 criteria; ISO 122 + 96, HIPAA 87, GDPR 212 leaves", async () => {
    const current = await loadRelease();

    const scored = (key: string, profiles?: Parameters<typeof scoredRequirementIds>[2]) =>
      scoredRequirementIds(frameworkOf(key), frameworkRows(current, frameworkOf(key)), profiles);

    expect(scored("soc2").size).toBe(33);
    expect(
      scored("soc2", [
        "security",
        "availability",
        "confidentiality",
        "processing_integrity",
        "privacy",
      ]).size,
    ).toBe(69);

    const iso = scored("iso27001");

    expect([...iso].filter((id) => id.startsWith("general-iso-27001-2022:"))).toHaveLength(122);
    expect([...iso].filter((id) => id.startsWith("general-iso-27002-2022:"))).toHaveLength(96);
    expect(scored("hipaa-security").size).toBe(87);
    expect(scored("gdpr").size).toBe(212);
  });

  test("the score examples of 7.4 hold on the real rows", async () => {
    const current = await loadRelease();
    const weights = new Map(current.controls.map((control) => [control.id, control.weight]));

    const linksOf = (id: string) =>
      current.requirementControls.flatMap((link) =>
        link.requirementId === id
          ? [
              {
                controlId: link.controlId,
                relationship: link.relationship,
                strength: link.strength,
                weight: weights.get(link.controlId) ?? 0,
              },
            ]
          : [],
      );

    type Link = ReturnType<typeof linksOf>[number];

    const scoreOf = (links: readonly Link[], credit: (controlId: string) => number | null) =>
      requirementScore(
        links.map((link) => ({
          relationship: link.relationship,
          strength: link.strength,
          weight: link.weight,
          credit: credit(link.controlId),
        })),
      );

    const cc61 = linksOf("general-aicpa-tsc-2017:CC6.1");

    expect(cc61).toHaveLength(28);
    expect(cc61.reduce((sum, link) => sum + link.weight, 0)).toBe(266);
    expect(cc61.every((link) => link.strength === 5)).toBe(true);
    expect(scoreOf(cc61, (id) => (id === "CRY-09" || id === "NET-06.1" ? 0 : 1)).score).toBeCloseTo(
      0.932,
      3,
    );

    const cc62 = linksOf("general-aicpa-tsc-2017:CC6.2");

    expect(cc62.map((link) => [link.controlId, link.weight]).toSorted()).toEqual([
      ["IAC-04", 10],
      ["IAC-04.1", 10],
      ["IAC-12", 10],
    ]);

    const cc72 = linksOf("general-aicpa-tsc-2017:CC7.2");

    const credit72 = new Map([
      ["MON-16", 0],
      ["NET-32", 0],
      ["MON-26", 0.5],
    ]);

    expect(cc72).toHaveLength(16);
    expect(cc72.reduce((sum, link) => sum + link.strength * link.weight, 0)).toBe(680);
    expect(scoreOf(cc72, (id) => credit72.get(id) ?? 1).score).toBeCloseTo(0.849, 3);

    const a515 = linksOf("general-iso-27002-2022:5.15");

    expect(a515).toHaveLength(13);
    expect(a515.reduce((sum, link) => sum + link.strength * link.weight, 0)).toBe(710);

    const pes = (credit: number | null) =>
      scoreOf(a515, (id) => {
        if (id.startsWith("PES")) return credit;

        return id === "IAC-10" ? 0.5 : 1;
      });

    expect(pes(0).score).toBeCloseTo(0.514, 3);
    expect(pes(1)).toMatchObject({ met: true });
    expect(pes(1).score).toBeCloseTo(0.965, 3);
    expect(pes(null).score).toBeCloseTo(0.936, 3);
  });

  test("every SCF control and ERL item that an adapter names exists in the release", async () => {
    const current = await loadRelease();
    const controls = new Set(current.controls.map((control) => control.id));
    const items = new Set(current.evidenceRequests.map((request) => request.id));

    const named = [
      ...Object.values(WORKFORCE_CONTROLS).flat(),
      ...VENDOR_CONTROLS,
      ...RISK_REGISTER_CONTROLS,
      RISK_ACCEPTANCE_CONTROL,
    ];

    for (const rule of named) {
      expect(controls.has(rule.control)).toBe(true);

      for (const code of rule.evidenceCodes) expect(items.has(code)).toBe(true);
    }
  });
});
