import { describe, expect, test } from "bun:test";
import { CUSTOM_FRAMEWORK_KEY } from "@comp/core/compliance";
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
    expect(keys.every((key) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key))).toBe(true);
    // A custom framework's key never collides with a catalog one (ADR 0067).
    expect(keys.some((key) => CUSTOM_FRAMEWORK_KEY.test(key))).toBe(false);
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

  test("CMMC: a practice such as ACL2.-3.1.1 stands alone", () => {
    const codes = new Set(["ACL2.-3.1", "ACL2.-3.1.1", "ACL2.-3.1.10", "SIL2.-3.14.7"]);
    const cmmc = (code: string) => parentCodeFor("usa-federal-dow-cmmc-2-level-2", code, codes);

    expect(cmmc("ACL2.-3.1.1")).toBeNull();
    expect(cmmc("ACL2.-3.1.10")).toBeNull();
    expect(cmmc("SIL2.-3.14.7")).toBeNull();
  });

  test("NIST CSF: subcategories under categories under functions", () => {
    const codes = new Set(["GV", "GV.OC", "GV.OC-01", "RS.MI", "RS.MI-02"]);
    const csf = (code: string) => parentCodeFor("general-nist-csf-2-0", code, codes);

    expect(csf("GV.OC-01")).toBe("GV.OC");
    expect(csf("GV.OC")).toBe("GV");
    expect(csf("GV")).toBeNull();
    expect(csf("RS.MI-02")).toBe("RS.MI");
  });

  test("Cyber Essentials: each dashed item under the one before it", () => {
    const codes = new Set(["1", "3", "3-BP4", "3-BP4-1", "5-BP2-2"]);

    const ce = (code: string) =>
      parentCodeFor("emea-gbr-cyber-essentials-requirements-3-3", code, codes);

    expect(ce("3-BP4-1")).toBe("3-BP4");
    expect(ce("3-BP4")).toBe("3");
    expect(ce("1")).toBeNull();
    expect(ce("5-BP2-2")).toBeNull();
  });

  test("NIST 800-53 and 800-171: enhancements and lettered parts under their control", () => {
    const codes = new Set(["AC-02", "AC-02(01)", "03.01.01", "03.01.01.c", "03.01.01.c.01"]);

    expect(parentCodeFor("general-nist-800-53-r5-2", "AC-02(01)", codes)).toBe("AC-02");
    expect(parentCodeFor("general-nist-800-53-r5-2", "AC-02", codes)).toBeNull();
    expect(parentCodeFor("general-nist-800-171-r3", "03.01.01.c.01", codes)).toBe("03.01.01.c");
    expect(parentCodeFor("general-nist-800-171-r3", "03.01.01", codes)).toBeNull();
  });

  test("PCI DSS, CIS and CCPA: dotted and bracketed levels", () => {
    const codes = new Set(["1.2", "1.2.1", "3.5.1", "3.5.1.2", "15", "15.4", "7004(a)(2)"]);

    expect(parentCodeFor("general-pci-dss-4-0-1", "3.5.1.2", codes)).toBe("3.5.1");
    expect(parentCodeFor("general-pci-dss-4-0-1", "1.2.1", codes)).toBe("1.2");
    expect(parentCodeFor("general-cis-csc-8-1", "15.4", codes)).toBe("15");
    expect(parentCodeFor("usa-state-ca-ccpa-cpra-2026", "7004(a)(2)(A)", codes)).toBe("7004(a)(2)");
  });

  test("ISO 27701 and 42001: clauses as ISO 27001, Annex A inside the same document", () => {
    const codes = new Set(["4.0", "4.2", "4.2(a)", "6.1.2", "6.1.2(d)", "A.6", "A.6.2", "A.6.2.5"]);

    expect(parentCodeFor("general-iso-27701-2025", "4.2(a)", codes)).toBe("4.2");
    expect(parentCodeFor("general-iso-42001-2023", "6.1.2(d)(3)", codes)).toBe("6.1.2(d)");
    expect(parentCodeFor("general-iso-42001-2023", "A.6.2.5", codes)).toBe("A.6.2");
    expect(parentCodeFor("general-iso-42001-2023", "4.2", codes)).toBeNull();
  });

  test("EU acts: points under paragraphs under articles", () => {
    const codes = new Set(["Article 21", "Article 21.2", "Article 10.2", "Article 9.4"]);

    expect(parentCodeFor("emea-eu-nis2-2022", "Article 21.2(c)", codes)).toBe("Article 21.2");
    expect(parentCodeFor("emea-eu-ai-act-2024", "Article 10.2(a)", codes)).toBe("Article 10.2");
    expect(parentCodeFor("emea-eu-dora-2023", "Article 9.4(f)", codes)).toBe("Article 9.4");
  });

  test("wave 2 adds thirteen frameworks, each with its own focal document", () => {
    expect(FRAMEWORKS).toHaveLength(17);

    const all = FRAMEWORKS.flatMap((framework) => framework.fdis);

    expect(new Set(all).size).toBe(all.length);
    expect(frameworkByKey("cmmc-l2")?.fdis).toEqual(["usa-federal-dow-cmmc-2-level-2"]);
    expect(frameworkByKey("nist-csf")?.codeRule).toBe("dashed");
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
