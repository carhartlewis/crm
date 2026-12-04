import { expect, test } from "bun:test";
import { localComposerPrompts, mentionedFramework, composerPrompts } from "./recommendations.ts";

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

test("topic matches are available while Jev is pending and ignore incidental substrings", () => {
  const presets = composerPrompts();

  expect(localComposerPrompts(presets, "Can we review our vendors?", false)).toContain(
    "Review vendors that need attention",
  );
  expect(localComposerPrompts(presets, "any evidence?", false)).toEqual([
    "Find controls with missing evidence",
  ]);
  expect(localComposerPrompts(presets, "can you", false)).toEqual([]);
  expect(localComposerPrompts(presets, "risky business", false)).toEqual([]);
});

test("common paraphrases and an unfinished topic match locally", () => {
  const prompts = composerPrompts();
  expect(localComposerPrompts(prompts, "which suppliers", false)[0]).toBe(
    "Review vendors that need attention",
  );
  expect(localComposerPrompts(prompts, "show missing evid", false)[0]).toBe(
    "Find controls with missing evidence",
  );
  expect(localComposerPrompts(prompts, "event", false)).toEqual([]);
});
