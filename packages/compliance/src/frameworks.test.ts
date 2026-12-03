import { describe, expect, test } from "bun:test";
import {
  displayCode,
  FRAMEWORKS,
  frameworkByKey,
  frameworkOfFdi,
  isPointOfFocus,
  parentCodeFor,
  type ScoredInput,
  scoredRequirementIds,
  soc2ProfileOf,
} from "./frameworks.ts";

describe("supported frameworks", () => {
  test("keys are unique and each names its focal documents", () => {
    const keys = FRAMEWORKS.map((framework) => framework.key);

    expect(new Set(keys).size).toBe(keys.length);
    expect(frameworkByKey("iso27001")?.fdis).toEqual([
      "general-iso-27001-2022",
      "general-iso-27002-2022",
    ]);
    expect(frameworkByKey("pci")).toBeUndefined();
  });

  test("a SOC 2 code belongs to the profile of its prefix, PI1 before P", () => {
    expect(soc2ProfileOf("CC6.1")).toBe("security");
    expect(soc2ProfileOf("A1.2")).toBe("availability");
    expect(soc2ProfileOf("C1.1")).toBe("confidentiality");
    expect(soc2ProfileOf("PI1.3")).toBe("processing_integrity");
    expect(soc2ProfileOf("P4.1")).toBe("privacy");
    expect(soc2ProfileOf("X1")).toBeNull();
  });

  test("points of focus are told apart from criteria", () => {
    expect(isPointOfFocus("CC6.1-POF3")).toBe(true);
    expect(isPointOfFocus("CC6.1")).toBe(false);
  });
});

describe("parent code rules", () => {
  test("SOC 2: a point of focus hangs under its criterion; criteria have none", () => {
    const codes = new Set(["CC6.1", "CC6.1-POF3", "P1.0", "P1.1"]);

    expect(parentCodeFor("general-aicpa-tsc-2017", "CC6.1-POF3", codes)).toBe("CC6.1");
    expect(parentCodeFor("general-aicpa-tsc-2017", "CC6.1", codes)).toBeNull();
    expect(parentCodeFor("general-aicpa-tsc-2017", "P1.1", codes)).toBeNull();
  });

  test("ISO 27001 clauses: brackets and dotted numbers, skipping missing levels", () => {
    const codes = new Set(["4.0", "4.2", "4.2(a)", "6.1.2", "6.1.2(a)", "6.1.2(a)(1)", "9.2.1"]);
    const iso = (code: string) => parentCodeFor("general-iso-27001-2022", code, codes);

    expect(iso("4.2(a)")).toBe("4.2");
    expect(iso("4.2")).toBeNull();
    expect(iso("4.0")).toBeNull();
    expect(iso("6.1.2(a)(1)")).toBe("6.1.2(a)");
    expect(iso("9.2.1(a)(1)")).toBe("9.2.1");
  });

  test("ISO 27001 Annex A: an N.0 heading is no control's parent", () => {
    const codes = new Set(["3.0", "3.1", "5.0", "5.15"]);

    expect(parentCodeFor("general-iso-27002-2022", "3.1", codes)).toBeNull();
    expect(parentCodeFor("general-iso-27002-2022", "5.15", codes)).toBeNull();
  });

  test("HIPAA: each bracketed level hangs under the one before it", () => {
    const codes = new Set(["§ 164.308", "§ 164.308(a)", "§ 164.308(a)(1)", "§ 164.308(a)(1)(ii)"]);

    const hipaa = (code: string) =>
      parentCodeFor("usa-federal-law-hipaa-security-rule-2013", code, codes);

    expect(hipaa("§ 164.308(a)(1)(ii)(A)")).toBe("§ 164.308(a)(1)(ii)");
    expect(hipaa("§ 164.308(a)")).toBe("§ 164.308");
    expect(hipaa("§ 164.308")).toBeNull();
  });

  test("GDPR: points under paragraphs under articles", () => {
    const codes = new Set(["Article 5", "Article 5.1", "Article 5.1(a)"]);
    const gdpr = (code: string) => parentCodeFor("emea-eu-gdpr-2016", code, codes);

    expect(gdpr("Article 5.1(a)")).toBe("Article 5.1");
    expect(gdpr("Article 5.1")).toBe("Article 5");
    expect(gdpr("Article 5")).toBeNull();
  });

  test("every supported framework names a rule, and ISO Annex A shows as A.", () => {
    for (const framework of FRAMEWORKS) {
      for (const fdi of framework.fdis) expect(frameworkOfFdi(fdi)?.key).toBe(framework.key);
    }

    const iso = frameworkByKey("iso27001");

    expect(iso && displayCode(iso, "general-iso-27002-2022", "5.15")).toBe("A.5.15");
    expect(iso && displayCode(iso, "general-iso-27001-2022", "4.2(a)")).toBe("4.2(a)");
  });
});

const requirement = (
  id: string,
  parentId: string | null,
  mapped = true,
  code = id,
): ScoredInput => ({ id, code, parentId, mapped });

describe("scored requirements (7.3)", () => {
  test("leaf: a mapped requirement that no mapped requirement hangs under, at any depth", () => {
    const iso = frameworkByKey("iso27001");

    if (!iso) throw new Error("iso27001 is missing");

    const scored = scoredRequirementIds(iso, [
      requirement("4.0", null, false),
      requirement("4.2", "4.0"),
      requirement("4.2(a)", "4.2"),
      requirement("6.1", null),
      requirement("6.1.2", "6.1", false),
      requirement("6.1.2(a)", "6.1.2"),
      requirement("7.1", null),
      requirement("8.1", null, false),
    ]);

    expect([...scored].toSorted()).toEqual(["4.2(a)", "6.1.2(a)", "7.1"]);
  });

  test("criterion: SOC 2 criteria of the chosen profiles; security is always on", () => {
    const soc2 = frameworkByKey("soc2");

    if (!soc2) throw new Error("soc2 is missing");

    const rows = [
      requirement("CC6.1", null),
      requirement("CC6.1-POF1", "CC6.1"),
      requirement("CC6.5", null, false),
      requirement("A1.1", null),
      requirement("PI1.1", null),
      requirement("P1.0", null),
    ];

    expect([...scoredRequirementIds(soc2, rows)]).toEqual(["CC6.1"]);
    expect([...scoredRequirementIds(soc2, rows, ["security", "processing_integrity"])]).toEqual([
      "CC6.1",
      "PI1.1",
    ]);
    expect(scoredRequirementIds(soc2, rows, ["availability", "privacy"]).size).toBe(3);
  });
});
