import { expect, test } from "bun:test";
import { changedSections } from "./changed-sections.ts";

test("marks only revised and added sections, including nested headings", () => {
  const before = "# Policy\n\n## Purpose\n\nOriginal\n\n### Access\n\nUse MFA";
  const after = before.replace("Original", "Revised") + "\n\n## Review\n\nAnnually";

  expect([...changedSections(before, after)]).toEqual([2, 4]);
  expect([...changedSections(before, before)]).toEqual([]);
});
