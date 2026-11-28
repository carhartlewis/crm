import { expect, test } from "bun:test";
import { highlightLines } from "./code-block";

test("tokens take their colours from the --code-* tokens", () => {
  const lines = highlightLines('// note\nconst name = "Ada";\n', "typescript");

  expect(lines).toHaveLength(2);
  expect(lines[0]?.[0]).toMatchObject({ content: "// note", color: "var(--code-comment)" });

  const colours = new Set(lines.flat().map((token) => token.color));

  for (const colour of colours) expect(colour).toStartWith("var(--code-");

  expect(colours).toContain("var(--code-string)");
  expect(colours).toContain("var(--code-keyword)");
});

test("a trailing new line adds no empty last line", () => {
  expect(highlightLines("a\nb\n", "typescript")).toHaveLength(2);
});
