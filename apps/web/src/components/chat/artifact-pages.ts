import { parse } from "csv-parse/browser/esm/sync";
import { unzipSync, strFromU8 } from "fflate";
import { XMLParser } from "fast-xml-parser";

interface Node {
  [key: string]: Node[] | string | Record<string, string>;
}

function strings(nodes: Node[], tag: string): string[] {
  const result: string[] = [];

  function visit(children: Node[], inside: boolean) {
    for (const child of children) {
      for (const [key, value] of Object.entries(child)) {
        if (key === "#text" && (inside || tag === "#text")) result.push(String(value));

        if (Array.isArray(value)) visit(value, inside || key === tag);
      }
    }
  }

  visit(nodes, false);

  return result;
}

function elements(tree: Node[], tag: string): Node[][] {
  return tree.flatMap((node) =>
    Object.entries(node).flatMap(([key, value]): Node[][] =>
      Array.isArray(value) ? (key === tag ? [value] : elements(value, tag)) : [],
    ),
  );
}

function chunks(text: string) {
  return text.match(/[\s\S]{1,4800}(?:\n|$)|[\s\S]{1,4800}/g) ?? [""];
}

export type ArtifactPage = string | string[][];

function rowPages(rows: string[][]): string[][][] {
  const pages: string[][][] = [];

  for (let i = 0; i < rows.length; i += 40) pages.push(rows.slice(i, i + 40));

  return pages;
}

export function artifactPages(bytes: Uint8Array, ext: string): ArtifactPage[] {
  if (!["docx", "pptx", "xlsx", "odt", "odp", "ods"].includes(ext)) {
    const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);

    if (source.includes("\0")) return [];

    if (ext === "csv" || ext === "tsv")
      return rowPages(
        parse(source, {
          delimiter: ext === "tsv" ? "\t" : ",",
          relax_column_count: true,
          bom: true,
        }),
      );

    return chunks(source);
  }

  const parser = new XMLParser({
    preserveOrder: true,
    parseTagValue: false,
    trimValues: false,
    processEntities: false,
    ignoreAttributes: false,
  });

  let total = 0;

  const files = unzipSync(bytes, {
    filter: (entry) => {
      if (
        !/^(?:word\/document|ppt\/slides\/slide\d+|xl\/(?:worksheets\/sheet\d+|sharedStrings)|content)\.xml$/.test(
          entry.name,
        )
      )
        return false;
      total += entry.originalSize;

      if (total > 16 * 1024 * 1024) throw new Error("File is too large to preview.");

      return true;
    },
  });

  const nodes = (file: Uint8Array): Node[] => parser.parse(strFromU8(file));
  const shared = files["xl/sharedStrings.xml"];

  const dictionary = shared
    ? elements(nodes(shared), "si").map((item) => strings(item, "t").join(""))
    : [];

  return Object.entries(files)
    .filter(([name]) => !name.endsWith("sharedStrings.xml"))
    .toSorted(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))
    .flatMap(([name, file]): ArtifactPage[] => {
      const tree = nodes(file);

      if (name.startsWith("xl/")) {
        const rows = elements(tree, "row").map((row) =>
          row
            .filter((node) => "c" in node)
            .map((cell) => {
              if (!Array.isArray(cell.c)) return "";
              const val = strings(cell.c, "v").join("");
              const attrs = cell[":@"];

              return attrs &&
                Object.entries(attrs).some(([key, value]) => key === "@_t" && value === "s")
                ? (dictionary[Number(val)] ?? "")
                : val || strings(cell.c, "t").join("");
            }),
        );

        return rowPages(rows);
      }

      const tag = ext === "pptx" ? "a:p" : ext === "docx" ? "w:p" : "text:p";

      if (ext === "odp")
        return elements(tree, "draw:page").map((slide) =>
          elements(slide, "text:p")
            .map((p) => strings(p, "#text").join(""))
            .join("\n\n"),
        );

      if (ext === "ods")
        return elements(tree, "table:table").flatMap((sheet) =>
          rowPages(
            elements(sheet, "table:table-row").map((row) =>
              elements(row, "table:table-cell").map((cell) => strings(cell, "#text").join("")),
            ),
          ),
        );

      const paras = elements(tree, tag).map((p) =>
        strings(p, ext === "pptx" ? "a:t" : ext === "docx" ? "w:t" : "#text").join(""),
      );

      return chunks(paras.join("\n\n"));
    });
}
