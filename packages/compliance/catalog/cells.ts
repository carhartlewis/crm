import ExcelJS, { type Cell, type Row, type Worksheet } from "exceljs";

/**
 * Cell reading for the catalog workbooks (spec 6.2). Text keeps the source exactly: rich text
 * runs are joined and only the ends are trimmed. A cell this reader cannot read faithfully, such
 * as a formula with no cached value or an error, fails with its sheet and address.
 */

/** A failure that names where in which file it happened. */
export class SourceError extends Error {
  constructor(
    readonly location: string,
    message: string,
  ) {
    super(`${location}: ${message}`);
  }
}

export function cellText(cell: Cell): string {
  if (cell.type === ExcelJS.ValueType.Formula && cell.result === undefined) {
    throw new Error(`${cell.address}: formula has no cached value`);
  }

  if (cell.type === ExcelJS.ValueType.Error) {
    throw new Error(`${cell.address}: error cell`);
  }

  if (cell.type === ExcelJS.ValueType.Date) {
    throw new Error(`${cell.address}: date cell`);
  }

  return cell.text.trim();
}

/** A header cell with its line breaks and runs of spaces folded, for comparison. */
export function headerText(cell: Cell) {
  return cellText(cell).replace(/\s+/g, " ").trim();
}

/** The text of columns 1 to `columns` of a row. */
export function rowText(row: Row, columns: number) {
  return Array.from({ length: columns }, (_, index) => cellText(row.getCell(index + 1)));
}

/**
 * Ids in one cell. Several ids are separated by line breaks only, because some ids hold commas
 * (spec 6.3). `N/A` and `NONE` mean no id.
 */
export function splitIds(text: string) {
  return text
    .split("\n")
    .map((id) => id.trim())
    .filter((id) => id !== "" && id !== "N/A" && id !== "NONE");
}

/** Runs `parse` on every row after `headerRows`, naming the sheet and row in any failure. */
export function eachDataRow(
  file: string,
  sheet: Worksheet,
  headerRows: number,
  parse: (row: Row) => void,
) {
  sheet.eachRow((row, number) => {
    if (number <= headerRows) return;

    try {
      parse(row);
    } catch (error) {
      if (error instanceof SourceError) throw error;

      throw new SourceError(
        `${file}:${sheet.name}:row ${number}`,
        error instanceof Error ? error.message : String(error),
      );
    }
  });
}
