import type { Relationship } from "@comp/core/compliance";
import ExcelJS, { type Cell, type Row } from "exceljs";
import { parentCodeFor } from "../src/frameworks.ts";
import { cellText, eachDataRow, headerText, SourceError } from "./cells.ts";
import type { FocalDocument, RequirementControlRow, RequirementRow } from "./rows.ts";
import {
  clampStrength,
  PLACEHOLDER_TEXT,
  parseStrength,
  requirementName,
  requirementText,
  rowRelation,
} from "./rules.ts";

/**
 * Reads one STRM workbook (spec 6.2 step 2): only its first sheet. Rows 1 to 3 hold metadata,
 * row 5 the header, and data starts at row 6. Columns A to K are read by position after their
 * headers are checked against the known variants.
 */

/** The known header variants of columns A to K, after folding whitespace. */
const STRM_HEADERS: readonly RegExp[] = [
  /^(?:CMMC )?FDE ?#$/,
  /^FDE Name(?: \(Related EO 14028 Section\))?$/,
  /^Focal Document Element \(FDE\) Description(?:▪| NIST SP 800-161 R1 Supplemental C-SCRM Guidance)?$/,
  /^STRM Rationale$/,
  /^STRM Relationship$/,
  /^SCF Control$/,
  /^SCF #$/,
  /^Secure Controls Framework \(SCF\) Control Description$/,
  /^Strength of Relationship(?: \(optional\))?$/,
  /^Notes(?: \(optional\))?$/,
  /^Leg(?:a|e)cy SCF #$/,
];

const REFERENCE = /^Secure Controls Framework \(SCF\) version (\d{4}\.\d+)$/;

/**
 * The one date cell of the STRM files: HIPAA Simplification `§ 164.534(b)(1)` holds Excel's date
 * for its displayed text `14-Apr-03`. Any other date fails.
 */
function fdeText(file: string, cell: Cell) {
  if (
    file.endsWith("scf-strm-usa-federal-law-hipaa-simplification-2013.xlsx") &&
    cell.address === "C1285" &&
    cell.value instanceof Date &&
    cell.value.toISOString() === "2003-04-14T00:00:00.000Z"
  ) {
    return "14-Apr-03";
  }

  return cellText(cell);
}

const sha256 = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");

interface Draft {
  readonly sourceId: string;
  readonly rawName: string;
  readonly rawText: string;
  readonly key: string;
  readonly sort: number;
  mapped: boolean;
  id: string;
}

export interface StrmOptions {
  /** The SCF version the release reads; a file made for another fails. */
  readonly scfVersion: string;
  /** Every SCF # of the release. A link to any other fails. */
  readonly controls: ReadonlySet<string>;
}

export async function readStrm(
  path: string,
  file: string,
  options: StrmOptions,
): Promise<FocalDocument> {
  const workbook = new ExcelJS.Workbook();

  await workbook.xlsx.readFile(path);

  const sheet = workbook.worksheets[0];

  if (!sheet) throw new SourceError(file, "no sheet");

  const fdi = /(?:^|\/)scf-strm-(.+)\.xlsx$/.exec(file)?.[1];

  if (!fdi) throw new SourceError(file, "the file name is not scf-strm-<FDI>.xlsx");

  const reference = cellText(sheet.getRow(2).getCell(2));
  const target = REFERENCE.exec(reference)?.[1];

  if (target !== options.scfVersion) {
    throw new SourceError(
      `${file}:${sheet.name}:row 2`,
      `the file maps "${reference}", not SCF ${options.scfVersion}`,
    );
  }

  STRM_HEADERS.forEach((pattern, index) => {
    const header = headerText(sheet.getRow(5).getCell(index + 1));

    if (!pattern.test(header)) {
      throw new SourceError(
        `${file}:${sheet.name}:row 5`,
        `unknown header "${header}" in column ${index + 1}`,
      );
    }
  });

  const drafts = new Map<string, Draft>();
  const order: Draft[] = [];
  const links: { draft: Draft; link: Omit<RequirementControlRow, "requirementId"> }[] = [];
  const counts = { rows: 0, equal: 0, subsetOf: 0, intersectsWith: 0, none: 0 };
  let droppedLinks = 0;
  let clamped = 0;
  let placeholderTexts = 0;

  eachDataRow(file, sheet, 5, (row: Row) => {
    const sourceId = cellText(row.getCell(1));
    const rawName = cellText(row.getCell(2));
    const rawText = fdeText(file, row.getCell(3));

    if (!sourceId && !rawName && !rawText) return;

    counts.rows += 1;

    if (rawText.startsWith(PLACEHOLDER_TEXT)) placeholderTexts += 1;

    // One requirement per distinct (FDE #, name, text): a variant with the same FDE # and other
    // content is its own requirement, and a repeat of the same content is the same one.
    const key = JSON.stringify([sourceId, rawName, rawText]);
    let draft = drafts.get(key);

    if (!draft) {
      draft = { sourceId, rawName, rawText, key, sort: order.length + 1, mapped: false, id: "" };
      drafts.set(key, draft);
      order.push(draft);
    }

    const relation = rowRelation(cellText(row.getCell(5)));

    if (relation.kind === "drop") {
      droppedLinks += 1;

      return;
    }

    if (relation.kind === "none") {
      counts.none += 1;

      return;
    }

    const controlId = cellText(row.getCell(7));

    if (!options.controls.has(controlId)) throw new Error(`unknown SCF # "${controlId}"`);

    const relationship: Relationship = relation.relationship;
    const raw = parseStrength(cellText(row.getCell(9)));
    const strength = clampStrength(relationship, raw);

    if (strength !== raw) clamped += 1;

    if (relationship === "equal") counts.equal += 1;
    else if (relationship === "subset_of") counts.subsetOf += 1;
    else counts.intersectsWith += 1;

    draft.mapped = true;

    const notes = cellText(row.getCell(10));

    links.push({
      draft,
      link: { controlId, relationship, strength, notes: notes === "" ? null : notes },
    });
  });

  // The first requirement with an FDE # keeps `<fdi>:<FDE #>`; later variants add `:<n>`.
  const seen = new Map<string, number>();

  for (const draft of order) {
    const occurrence = (seen.get(draft.sourceId) ?? 0) + 1;

    seen.set(draft.sourceId, occurrence);
    draft.id = `${fdi}:${draft.sourceId}${occurrence > 1 ? `:${occurrence}` : ""}`;
  }

  const codes = new Set(order.flatMap((draft) => (draft.sourceId === "" ? [] : [draft.sourceId])));

  const requirements: RequirementRow[] = order.map((draft) => ({
    id: draft.id,
    frameworkId: fdi,
    sourceId: draft.sourceId === "" ? null : draft.sourceId,
    name: requirementName(draft.rawName),
    text: requirementText(draft.rawText),
    parentSourceId: draft.sourceId === "" ? null : parentCodeFor(fdi, draft.sourceId, codes),
    sort: draft.sort,
    textSource: "strm",
    mapped: draft.mapped,
    contentSha256: sha256(draft.key),
  }));

  const kept = new Set<string>();
  const rows: RequirementControlRow[] = [];
  let duplicateLinks = 0;

  for (const { draft, link } of links) {
    const pair = `${draft.id}\n${link.controlId}`;

    if (kept.has(pair)) {
      duplicateLinks += 1;
      continue;
    }

    kept.add(pair);
    rows.push({ requirementId: draft.id, ...link });
  }

  return {
    fdi,
    file,
    requirements,
    links: rows,
    stats: {
      rows: counts.rows,
      requirements: requirements.length,
      mapped: requirements.filter((requirement) => requirement.mapped).length,
      controls: new Set(rows.map((row) => row.controlId)).size,
      equal: counts.equal,
      subsetOf: counts.subsetOf,
      intersectsWith: counts.intersectsWith,
      none: counts.none,
    },
    droppedLinks,
    duplicateLinks,
    clamped,
    placeholderTexts,
  };
}
