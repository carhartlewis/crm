import { expect, test } from "bun:test";
import { strToU8, zipSync } from "fflate";
import { artifactPages } from "./artifact-pages.ts";

const slide = (title: string) =>
  strToU8(
    `<p:sld><a:p><a:r><a:t>${title}</a:t></a:r></a:p><a:p><a:r><a:t>Details</a:t></a:r></a:p></p:sld>`,
  );

test("slides stay in numeric order and paragraphs stay selectable", () => {
  expect(
    artifactPages(
      zipSync({ "ppt/slides/slide10.xml": slide("Ten"), "ppt/slides/slide2.xml": slide("Two") }),
      "pptx",
    ),
  ).toEqual(["Two\n\nDetails", "Ten\n\nDetails"]);
});

test("spreadsheet cells resolve shared strings", () => {
  const bytes = zipSync({
    "xl/sharedStrings.xml": strToU8("<sst><si><t>Revenue</t></si></sst>"),
    "xl/worksheets/sheet1.xml": strToU8(
      '<worksheet><row><c t="s"><v>0</v></c><c><v>15</v></c></row></worksheet>',
    ),
  });

  expect(artifactPages(bytes, "xlsx")).toEqual(["Revenue\t15"]);
});

test("paging preserves the source text", () => {
  const text = "word ".repeat(4000);
  const pages = artifactPages(strToU8(text), "txt");
  expect(pages.length).toBeGreaterThan(1);
  expect(pages.join("")).toBe(text);
});
