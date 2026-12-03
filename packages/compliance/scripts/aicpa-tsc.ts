/**
 * Converts the AICPA Trust Services Criteria (2017, with the 2022 points of focus) into
 * `sources/aicpa/tsc-2017.json` (spec 6.1): one `{ id, name, text }` per SOC 2 requirement, keyed
 * by its STRM FDE # (`CC6.1`, `CC6.1-POF3`). It reads the document as `pdftotext -layout` prints
 * it, then run `bun run sources:manifest`:
 *
 *   pdftotext -layout 2017-trust-services-criteria-with-revised-points-of-focus-2022.pdf tsc.txt
 *   bun scripts/aicpa-tsc.ts tsc.txt
 */
import { AICPA_FILE, type AicpaCriterion } from "../catalog/aicpa.ts";
import { SOURCES_DIR } from "../src/sources.ts";

const CRITERION = /^\s*((?:CC|PI|[ACP])\d\.\d)\s{2,}(\S.*)$/;
const BULLET = /^\s*•\s+(\S.*)$/;
const SUB_ITEM = /^\s*—\s+(\S.*)$/;
const PAGE_LINES = [/^\s*TSP\s+TRUST SERVICES CRITERIA AND POINTS OF FOCUS\s*$/, /^\s*Ref\. #\s*$/];
const PAGE_FOOTER = /^\s*Page \d+\s*$/;
const FOOTNOTE = /^\s*fn \d+\s*$/;
const LEAD_IN = /^(?:The following points? of focus|Points of focus|Additional points? of focus)/;
const COSO = /^COSO Principle (\d+): (.*)$/;

/** The name of each criterion that is not a COSO principle: its section of the document. */
const SECTIONS: readonly (readonly [RegExp, string])[] = [
  [/^CC6\./, "Logical and Physical Access Controls"],
  [/^CC7\./, "System Operations"],
  [/^CC8\./, "Change Management"],
  [/^CC9\./, "Risk Mitigation"],
  [/^A1\./, "Additional Criteria for Availability"],
  [/^C1\./, "Additional Criteria for Confidentiality"],
  [/^PI1\./, "Additional Criteria for Processing Integrity"],
];

/**
 * STRM numbers CC6.5's points of focus as the 2017 document did. The 2022 revision merged its
 * first point into the second, so the document's one point is POF2, and POF1 is the same point.
 */
const MERGED_FOCUS: ReadonlyMap<string, string> = new Map([["CC6.5-POF1", "CC6.5-POF2"]]);

/** A run of lines: running text, or one item of a dashed list with the column of its dash. */
interface Segment {
  readonly item: number | null;
  readonly lines: string[];
}

interface Entry {
  readonly id: string;
  readonly kind: "criterion" | "focus";
  readonly segments: Segment[];
}

const indentOf = (line: string) => line.length - line.trimStart().length;

/** Words the document itself hyphenates inside a line, so a hyphen at a line end keeps them. */
function hyphenatedWords(text: string) {
  return new Set(text.match(/[A-Za-z]+-[a-z]+/g) ?? []);
}

/** Joins wrapped lines: a hyphen at a line end joins the halves unless the word is hyphenated. */
function joinLines(lines: readonly string[], hyphenated: ReadonlySet<string>) {
  let text = "";

  for (const raw of lines) {
    const line = raw.trim();

    if (text === "") {
      text = line;
      continue;
    }

    const broken = /([A-Za-z]+)-$/.exec(text);
    const next = /^([a-z]+)/.exec(line);

    if (broken && next) {
      const whole = `${broken[1]}-${next[1]}`;

      text = hyphenated.has(whole) ? `${text}${line}` : `${text.slice(0, -1)}${line}`;
    } else {
      text = `${text} ${line}`;
    }
  }

  return text.replace(/\s+/g, " ").trim();
}

/** The table's lines without page headers, page footers, footnotes and footnote marks. */
function tableLines(text: string) {
  const all = text.split("\n");
  const start = all.findIndex((line) => CRITERION.test(line) && line.includes("CC1.1"));
  const end = all.findIndex((line, index) => index > start && /^Appendix A\b/.test(line.trim()));

  if (start < 0 || end < 0) throw new Error("aicpa: the criteria table was not found");

  const lines: string[] = [];
  let inFootnote = false;

  for (const line of all.slice(start, end)) {
    if (FOOTNOTE.test(line)) inFootnote = true;

    if (PAGE_FOOTER.test(line)) {
      inFootnote = false;
      // A page break ends a paragraph only where the text itself ends one.
      lines.push("\f");
      continue;
    }

    if (inFootnote || PAGE_LINES.some((pattern) => pattern.test(line))) continue;

    lines.push(line.replace(/\s+fn \d+\b/g, ""));
  }

  return lines;
}

const lastLine = (entry: Entry) => entry.segments.at(-1)?.lines.at(-1)?.trim() ?? ".";

const ends = (entry: Entry) => /[.:;)]$/.test(lastLine(entry));

/** Every criterion and point of focus of the table, in order. */
function entriesOf(lines: readonly string[]) {
  const entries: Entry[] = [];
  let current: Entry | undefined;
  let focus = 0;
  let criterion = "";
  let paragraph: "open" | "closed" = "closed";

  for (const line of lines) {
    if (line === "\f") continue;

    if (line.trim() === "") {
      paragraph = "closed";
      continue;
    }

    const opens = paragraph === "closed";

    paragraph = "open";

    const criterionMatch = CRITERION.exec(line);

    if (criterionMatch) {
      criterion = criterionMatch[1] ?? "";
      focus = [...MERGED_FOCUS.keys()].filter((id) => id.startsWith(`${criterion}-`)).length;
      current = {
        id: criterion,
        kind: "criterion",
        segments: [{ item: null, lines: [criterionMatch[2] ?? ""] }],
      };
      entries.push(current);
      continue;
    }

    const bullet = BULLET.exec(line);

    if (bullet) {
      focus += 1;
      current = {
        id: `${criterion}-POF${focus}`,
        kind: "focus",
        segments: [{ item: null, lines: [bullet[1] ?? ""] }],
      };
      entries.push(current);
      continue;
    }

    const subItem = SUB_ITEM.exec(line);

    if (subItem && opens && current?.kind === "focus") {
      current.segments.push({ item: indentOf(line), lines: [subItem[1] ?? ""] });
      continue;
    }

    if (opens && LEAD_IN.test(line.trim())) {
      current = undefined;
      continue;
    }

    // A wrapped line, or the rest of a paragraph a page break cut: it belongs to the open entry.
    if (current && (!opens || (!ends(current) && /^[a-z(]/.test(line.trim())))) {
      const segment = current.segments.at(-1);

      // A line at the dash's own column after a list item is running text again.
      if (segment && segment.item !== null && indentOf(line) <= segment.item)
        current.segments.push({ item: null, lines: [line] });
      else segment?.lines.push(line);

      continue;
    }

    // A section heading or the rest of a lead-in sentence.
    current = undefined;
  }

  return entries;
}

/** A criterion's name: its COSO principle, its privacy series heading, or its section. */
function nameOf(id: string, text: string, series: ReadonlyMap<string, string>) {
  const coso = COSO.exec(text);

  if (coso) return { name: `COSO Principle ${coso[1]}`, text: coso[2] ?? "" };

  // A privacy series heading, such as P1.0, is its own name and text.
  if (/^P\d\.0$/.test(id)) return { name: text, text };

  const heading = series.get(id.slice(0, 2));

  if (/^P\d\.\d$/.test(id) && heading) return { name: heading, text };

  const section = SECTIONS.find(([pattern]) => pattern.test(id));

  if (section) return { name: section[1], text };

  throw new Error(`aicpa: no name for ${id}`);
}

/** A point of focus's name (with its `[P]`/`[C]` marks, as STRM names it) and text. */
function focusOf(text: string) {
  // The document sometimes leaves out the space after the dash.
  const split = /\s—\s?/.exec(text);

  if (!split) throw new Error(`aicpa: a point of focus has no name: ${text.slice(0, 60)}`);

  return {
    name: text.slice(0, split.index).trim(),
    text: text.slice(split.index + split[0].length).trim(),
  };
}

export function convertTsc(text: string): AicpaCriterion[] {
  const hyphenated = hyphenatedWords(text);
  const series = new Map<string, string>();

  const converted: AicpaCriterion[] = [];

  for (const entry of entriesOf(tableLines(text))) {
    const full = entry.segments
      .map(
        (segment) => `${segment.item === null ? "" : "- "}${joinLines(segment.lines, hyphenated)}`,
      )
      .join("\n");

    const named = entry.kind === "focus" ? focusOf(full) : nameOf(entry.id, full, series);

    if (/^P\d\.0$/.test(entry.id)) series.set(entry.id.slice(0, 2), named.name);

    // STRM's earlier ids for this point come first, each with the point's name and text.
    for (const [id, into] of MERGED_FOCUS)
      if (into === entry.id) converted.push({ id, name: named.name, text: named.text });

    converted.push({ id: entry.id, name: named.name, text: named.text });
  }

  return converted;
}

if (import.meta.main) {
  const input = process.argv[2];

  if (!input) {
    console.error("usage: bun scripts/aicpa-tsc.ts <pdftotext -layout output>");
    process.exit(1);
  }

  const criteria = convertTsc(await Bun.file(input).text());

  await Bun.write(new URL(AICPA_FILE, SOURCES_DIR), `${JSON.stringify(criteria, null, 2)}\n`);

  console.log(`aicpa: ${criteria.length} entries in ${AICPA_FILE}`);
}
