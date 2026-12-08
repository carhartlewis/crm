import { describe, expect, test } from "bun:test";
import { Invalid } from "@comp/core/api";
import { Refusal } from "../compliance/context.ts";
import {
  cadenceOf,
  customControlCode,
  domainCode,
  frequencyOf,
  newRequirementCodes,
  oneToTen,
  parentCodeIn,
  relationshipOf,
  requirementFields,
} from "./structure-rules.ts";

/** What structure edits accept (ADR 0067): each rule refuses bad input with `Invalid`. */

/** The refusal's message when `run` refuses, else null. */
function refusal(run: () => void) {
  try {
    run();

    return null;
  } catch (error) {
    if (error instanceof Refusal && error.error instanceof Invalid) return error.error.message;

    throw error;
  }
}

describe("structure rules", () => {
  test("a custom control's code is upper-cased and never has the shape of an SCF id", () => {
    expect(customControlCode(" badge-1 ")).toBe("BADGE-1");
    expect(customControlCode("ACME.SEC_2")).toBe("ACME.SEC_2");
    expect(refusal(() => customControlCode("IAC-02"))).toContain("SCF id");
    expect(refusal(() => customControlCode("gov-04.2"))).toContain("SCF id");
    expect(refusal(() => customControlCode("A"))).toContain("2 to 32");
    expect(refusal(() => customControlCode("NO SPACES"))).toContain("2 to 32");
  });

  test("a domain is an SCF domain code, or CUSTOM when none is named", () => {
    expect(domainCode(undefined)).toBe("CUSTOM");
    expect(domainCode(" iac ")).toBe("IAC");
    expect(refusal(() => domainCode("IAC-02"))).toContain("SCF domain");
  });

  test("a strength or weight is a whole number from 1 to 10", () => {
    expect(oneToTen(undefined, "A weight")).toBeUndefined();
    expect(oneToTen(1, "A weight")).toBe(1);
    expect(oneToTen(10, "A weight")).toBe(10);
    expect(refusal(() => oneToTen(0, "A weight"))).toBe("A weight is a whole number from 1 to 10.");
    expect(refusal(() => oneToTen(11, "A weight"))).not.toBeNull();
    expect(refusal(() => oneToTen(2.5, "A weight"))).not.toBeNull();
  });

  test("relationships, cadences and frequencies come from their sets", () => {
    expect(relationshipOf("subset_of")).toBe("subset_of");
    expect(refusal(() => relationshipOf("equals"))).toContain("equal, subset_of");
    expect(cadenceOf(null)).toBeNull();
    expect(cadenceOf("quarterly")).toBe("quarterly");
    expect(refusal(() => cadenceOf("weekly"))).toContain("annual");
    expect(frequencyOf("monthly")).toBe("monthly");
    expect(refusal(() => frequencyOf("daily"))).toContain("yearly");
  });

  test("new requirement codes are unique in the batch and among live requirements", () => {
    expect([...newRequirementCodes(["A1", "A2"], new Set(["B1"]))]).toEqual(["A1", "A2"]);
    expect(refusal(() => newRequirementCodes(["A1", "A1"], new Set()))).toContain("twice");
    expect(refusal(() => newRequirementCodes(["B1"], new Set(["B1"])))).toContain("B1");
  });

  test("a parent code names another live requirement, never itself", () => {
    const codes = new Set(["A1", "A1.1"]);

    expect(parentCodeIn(null, "A1.1", codes)).toBeNull();
    expect(parentCodeIn("A1", "A1.1", codes)).toBe("A1");
    expect(refusal(() => parentCodeIn("A1.1", "A1.1", codes))).toContain("itself");
    expect(refusal(() => parentCodeIn("Z9", "A1.1", codes))).toContain("Z9");
  });

  test("a requirement's optional fields: undefined stays, empty clears, long text is refused", () => {
    expect(requirementFields({})).toEqual({
      name: undefined,
      text: undefined,
      parentCode: undefined,
    });
    expect(requirementFields({ name: "  ", text: null, parent_code: " A1 " })).toEqual({
      name: null,
      text: null,
      parentCode: "A1",
    });
    expect(refusal(() => requirementFields({ name: "x".repeat(301) }))).toContain("300");
  });
});
