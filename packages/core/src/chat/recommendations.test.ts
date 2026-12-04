import { expect, test } from "bun:test";
import { mentionedFramework, composerPrompts } from "./recommendations.ts";

test("a question can name a workspace framework inside a sentence", () => {
  const soc = { id: "fw1", key: "soc2", name: "SOC 2" };
  const iso = { id: "fw2", key: "iso27001", name: "ISO 27001:2022" };

  for (const question of ["Can you do SOC 2 compliance?", "soc2 audit", "Evidence for SOC-2"]) {
    expect(mentionedFramework(question, [iso, soc])).toEqual(soc);
  }

  expect(mentionedFramework("Help us with ISO 27001 compliance", [iso, soc])).toEqual(iso);
  expect(mentionedFramework("soc20", [soc])).toBeUndefined();
  expect(mentionedFramework("just saying hello", [soc])).toBeUndefined();
  expect(composerPrompts({ ...soc, kind: "framework" })[0]).toBe("Assess our SOC 2 readiness");
});
