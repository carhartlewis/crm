import { describe, expect, test } from "bun:test";
import { FRAMEWORKS, frameworkByKey, isPointOfFocus, soc2ProfileOf } from "./frameworks.ts";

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
