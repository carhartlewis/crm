import { defineSkill } from "eve/skills";

export default defineSkill({
  description:
    "Create or revise a spreadsheet, CSV export, structured dataset or analytical workbook.",
  content: `Preserve identifiers, units, dates, and source column names across revisions. Keep one header row and one observation per row. Use typed cells and formulas in workbooks. Quote delimiters, embedded quotes and newlines in CSV. Verify a round trip through a parser and compare row counts, totals and the last record before publishing. Keep textual input from Comp AI records as literal cell values.`,
});
