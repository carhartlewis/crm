import { describe, expect, test } from "bun:test";
import { riskViewParser } from "./risk-views.ts";

describe("Risks views in the URL", () => {
  test("?view=pentests opens the Pentests view; the register is the default", () => {
    expect(riskViewParser.parse("pentests")).toBe("pentests");
    expect(riskViewParser.parse("risks")).toBe("risks");
    expect(riskViewParser.parse("vendors")).toBeNull();
    expect(riskViewParser.defaultValue).toBe("risks");
  });
});
