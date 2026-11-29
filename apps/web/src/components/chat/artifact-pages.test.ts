import { staticHtml } from "./artifact-html.ts";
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

  expect(artifactPages(bytes, "xlsx")).toEqual([[["Revenue", "15"]]]);
});

test("paging preserves the source text", () => {
  const text = "word ".repeat(4000);
  const pages = artifactPages(strToU8(text), "txt");
  expect(pages.length).toBeGreaterThan(1);
  expect(pages.join("")).toBe(text);
});

test("CSV keeps quoted separators and multiline fields in a cell", () => {
  expect(artifactPages(strToU8('Name,Notes\n"Acme, Inc","First\nSecond"'), "csv")).toEqual([
    [
      ["Name", "Notes"],
      ["Acme, Inc", "First\nSecond"],
    ],
  ]);
});

test("HTML preserves the authored stylesheet and removes active navigation", () => {
  const html = staticHtml(
    '<style>h1{color:blue}</style><script>alert(1)</script><meta http-equiv="refresh" content="0;url=/"><h1>Brand</h1><a href="/account">Account</a>',
  );

  expect(html).toContain("h1{color:blue}");
  expect(html).toContain("<h1>Brand</h1>");
  expect(html).not.toContain("alert(1)");
  expect(html).not.toContain("refresh");
  expect(html).not.toContain('href="/account"');
});

test("HTML restores the workspace logo from its cache and keeps embedded SVG logos", () => {
  const html = staticHtml(
    '<img alt="Comp AI" src="logo.svg"><img alt="Customer" src="https://untrusted.example/img"><img alt="Vector" src="data:image/svg+xml;base64,PHN2Zy8+">',
    { name: "Comp AI", logo: "https://cache.example/public/comp.png" },
  );

  expect(html).toContain('src="https://cache.example/public/comp.png"');
  expect(html).toContain('src="data:image/svg+xml;base64,PHN2Zy8+"');
  expect(html).not.toContain("untrusted.example");
});

test("HTML preview keeps HTTPS, email and section links and drops executable and relative URLs", () => {
  const html = staticHtml(
    '<a href="#details">Details</a><a href="https://example.org/path">Site</a><a href="mailto:help@example.org">Email</a><a href="javascript:alert(1)">X</a><a href="/settings">Y</a>',
  );

  expect(html).toContain('href="#details"');
  expect(html).toContain('href="https://example.org/path"');
  expect(html).toContain('href="mailto:help@example.org"');
  expect(html).not.toContain("javascript:");
  expect(html).not.toContain('href="/settings"');
});

test("keeps inline brand marks and their geometry in HTML previews", () => {
  const html = staticHtml(
    '<svg aria-label="Brex" viewBox="0 0 122 32"><path fill="#000" d="M1 2h3v4z"/></svg>',
  );

  expect(html).toContain('aria-label="Brex"');
  expect(html).toContain('viewbox="0 0 122 32"');
  expect(html).toContain('<path fill="#000" d="M1 2h3v4z">');
});
