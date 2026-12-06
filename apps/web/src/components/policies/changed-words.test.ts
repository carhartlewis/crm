import { expect, test } from "bun:test";
import { changedWords, markdownWords } from "./changed-words.ts";

const marked = (before: string, after: string) => {
  const words = markdownWords(after);
  const changed = changedWords(markdownWords(before), words);

  return words.filter((_, index) => changed[index]);
};

test("marks only the words the new text adds or rewrites", () => {
  const before =
    "# Policy\n\n## Purpose\n\nAssets are listed every year.\n\n1. Laptops have an owner.";

  const after =
    "# Policy\n\n## Purpose\n\nAssets are listed and reviewed every quarter.\n\n1. Laptops have an owner.\n2. Servers are defined as code.";

  expect(marked(before, after)).toEqual([
    "and",
    "reviewed",
    "quarter.",
    "Servers",
    "are",
    "defined",
    "as",
    "code.",
  ]);
});

test("reads words as the editor shows them, without Markdown marks", () => {
  expect(markdownWords("## Scope\n\n- **Company** devices and [vendors](https://x.test)")).toEqual([
    "Scope",
    "Company",
    "devices",
    "and",
    "vendors",
  ]);
});

test("marks nothing when the text is the same, and everything when there was none", () => {
  const text = "## Purpose\n\nKeep assets safe.";

  expect(marked(text, text)).toEqual([]);
  expect(marked("", text)).toEqual(["Purpose", "Keep", "assets", "safe."]);
});
