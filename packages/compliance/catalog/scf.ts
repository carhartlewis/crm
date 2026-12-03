import ExcelJS, { type Row, type Workbook, type Worksheet } from "exceljs";
import { cellText, eachDataRow, headerText, SourceError, splitIds } from "./cells.ts";
import type {
  AliasRow,
  ControlRiskRow,
  ControlRow,
  ControlThreatRow,
  DomainRow,
  EvidenceRequestControlRow,
  EvidenceRequestRow,
  FrameworkRow,
  ObjectiveRow,
  RiskRow,
  ScfCatalog,
  ThreatRow,
} from "./rows.ts";
import {
  BASELINES,
  cadenceOf,
  csfFunctionOf,
  likelihoodOf,
  parentControlId,
  pptdfOf,
  rigorOf,
} from "./rules.ts";

/**
 * Reads the SCF workbook (spec 6.2 step 1): the main sheet, domains, focal documents, the
 * evidence request list, assessment objectives, the risk and threat catalogs and `READ THIS`.
 * Columns are read by position, and every position is checked against its header first.
 */

/** A header by column; `prefix` accepts any header that starts with it, such as a subtitle. */
type Expected = readonly (readonly [column: number, header: string, match?: "prefix"])[];

function checkHeaders(file: string, sheet: Worksheet, row: number, expected: Expected) {
  for (const [column, header, match] of expected) {
    const text = headerText(sheet.getRow(row).getCell(column));
    const known = match === "prefix" ? text.startsWith(header) : text === header;

    if (!known) {
      throw new SourceError(
        `${file}:${sheet.name}:row ${row}`,
        `unexpected header "${text}" in column ${column}, expected "${header}"`,
      );
    }
  }
}

function requireSheet(file: string, workbook: Workbook, name: string) {
  const found = workbook.getWorksheet(name);

  if (!found) throw new SourceError(file, `missing sheet "${name}"`);

  return found;
}

const text = (row: Row, column: number) => cellText(row.getCell(column));
const optional = (value: string) => (value === "" ? null : value);

const MAIN_HEADERS: Expected = [
  [1, "SCF Domain"],
  [2, "SCF Control"],
  [3, "SCF #"],
  [4, "Secure Controls Framework (SCF) Control Description"],
  [5, "Legacy SCF #"],
  [6, "Conformity Validation Cadence"],
  [7, "Evidence Request List (ERL) #"],
  [13, "SCF Control Question"],
  [14, "Relative Control Weighting"],
  [15, "PPTDF Applicability"],
  [16, "NIST CSF Function Grouping"],
  [17, "SCRM Focus TIER 1", "prefix"],
  [18, "SCRM Focus TIER 2", "prefix"],
  [19, "SCRM Focus TIER 3", "prefix"],
  [20, "Risk if Primary Control Not Implemented"],
  [21, "Possible Compensating Control #1"],
  [25, "Possible Compensating Control #2"],
  [29, "SCR-CMM Level 0", "prefix"],
  [34, "SCR-CMM Level 5", "prefix"],
  [35, "Orphaned Controls (no STRM mappings)"],
  [36, "SCF Community Derived"],
];

const MATURITY_COLUMNS = [29, 30, 31, 32, 33, 34];

/** The likelihood columns at the end of the main sheet: `Risk R-AC-1`, `Threat MT-9`. */
function likelihoodColumns(file: string, main: Worksheet, kind: "Risk" | "Threat") {
  const columns = new Map<string, number>();
  const pattern = new RegExp(`^${kind} (\\S+)$`);

  main.getRow(1).eachCell((cell, column) => {
    const id = pattern.exec(headerText(cell))?.[1];

    if (!id) return;

    if (columns.has(id)) {
      throw new SourceError(`${file}:${main.name}:row 1`, `repeated ${kind} column ${id}`);
    }

    columns.set(id, column);
  });

  return columns;
}

function readControls(file: string, main: Worksheet) {
  checkHeaders(file, main, 1, MAIN_HEADERS);

  const baselineColumns: [number, string][] = [];

  main.getRow(1).eachCell((cell, column) => {
    const baseline = BASELINES.get(headerText(cell));

    if (baseline) baselineColumns.push([column, baseline]);
  });

  if (baselineColumns.length !== BASELINES.size) {
    throw new SourceError(`${file}:${main.name}:row 1`, "missing baseline columns");
  }

  const controls: ControlRow[] = [];
  const controlErl: EvidenceRequestControlRow[] = [];

  eachDataRow(file, main, 1, (row) => {
    const id = text(row, 3);

    if (!id) return;

    if (!/^[A-Z]{3}-\d{2}(?:\.\d+)*$/.test(id)) throw new Error(`invalid SCF # "${id}"`);

    const weight = Number(text(row, 14));

    if (!Number.isInteger(weight) || weight < 1 || weight > 10) {
      throw new Error(`weight "${text(row, 14)}" is not from 1 to 10`);
    }

    controls.push({
      id,
      domainCode: id.slice(0, 3),
      parentId: parentControlId(id),
      name: text(row, 2),
      description: text(row, 4),
      question: optional(text(row, 13)),
      weight,
      pptdf: pptdfOf(text(row, 15)),
      csfFunction: csfFunctionOf(text(row, 16)),
      cadence: cadenceOf(text(row, 6)),
      scrmTiers: [1, 2, 3].filter((tier) => text(row, 16 + tier) !== ""),
      riskIfMissing: optional(text(row, 20)),
      compensatingIds: [...splitIds(text(row, 21)), ...splitIds(text(row, 25))],
      maturity: MATURITY_COLUMNS.map((column) => text(row, column)),
      baselines: baselineColumns.flatMap(([column, baseline]) =>
        text(row, column) === "" ? [] : [baseline],
      ),
      orphaned: text(row, 35) !== "",
      legacyIds: splitIds(text(row, 5)),
    });

    for (const erlId of splitIds(text(row, 7))) controlErl.push({ erlId, controlId: id });
  });

  return { controls, controlErl };
}

function readLikelihoods(
  file: string,
  main: Worksheet,
  kind: "Risk" | "Threat",
  ids: readonly string[],
) {
  const columns = likelihoodColumns(file, main, kind);
  const missing = ids.filter((id) => !columns.has(id));

  if (missing.length > 0 || columns.size !== ids.length) {
    throw new SourceError(
      `${file}:${main.name}:row 1`,
      `${kind} columns differ from the ${kind} Catalog`,
    );
  }

  const links: { controlId: string; id: string; likelihood: "likely" | "possible" }[] = [];

  eachDataRow(file, main, 1, (row) => {
    const controlId = text(row, 3);

    if (!controlId) return;

    for (const [id, column] of columns) {
      const likelihood = likelihoodOf(text(row, column));

      if (likelihood) links.push({ controlId, id, likelihood });
    }
  });

  return links;
}

function readDomains(file: string, domains: Worksheet) {
  checkHeaders(file, domains, 1, [
    [1, "#"],
    [2, "SCF Domain"],
    [3, "SCF Identifier"],
    [4, "Security, Compliance & Resilience (SCR) Principles"],
    [5, "Principle Intent"],
  ]);

  const rows: DomainRow[] = [];

  eachDataRow(file, domains, 1, (row) => {
    const code = text(row, 3);

    if (!code) return;

    rows.push({
      code,
      name: text(row, 2),
      principle: text(row, 4),
      intent: text(row, 5),
      sort: Number(text(row, 1)),
    });
  });

  return rows;
}

function readFrameworks(file: string, focal: Worksheet) {
  checkHeaders(file, focal, 1, [
    [1, "Geography"],
    [2, "SCF Column Header"],
    [3, "Focal Document Identifier (FDI)"],
    [4, "Source"],
    [5, "Focal Document Name (FDN)"],
    [6, "Focal Document Source (FDS)"],
  ]);

  const rows: FrameworkRow[] = [];

  eachDataRow(file, focal, 1, (row) => {
    const id = text(row, 3);

    if (!id) return;

    rows.push({
      id,
      name: text(row, 5),
      geography: optional(text(row, 1)),
      source: optional(text(row, 4)),
      publisherUrl: optional(text(row, 6)),
      columnHeader: optional(text(row, 2)),
    });
  });

  return rows;
}

function readEvidenceRequests(file: string, erl: Worksheet) {
  checkHeaders(file, erl, 1, [
    [2, "ERL #"],
    [3, "Area of Focus"],
    [4, "ERL Artifact"],
    [5, "Evidence Request List (ERL) Artifact Description"],
    [6, "SCF Control Mappings"],
  ]);

  const requests: EvidenceRequestRow[] = [];
  const links: EvidenceRequestControlRow[] = [];

  eachDataRow(file, erl, 1, (row) => {
    const id = text(row, 2);

    if (!id) return;

    requests.push({ id, area: text(row, 3), artifact: text(row, 4), description: text(row, 5) });

    for (const controlId of splitIds(text(row, 6))) links.push({ erlId: id, controlId });
  });

  return { requests, links };
}

function readObjectives(file: string, objectives: Worksheet) {
  checkHeaders(file, objectives, 1, [
    [1, "SCF #"],
    [2, "SCF AO #"],
    [3, "SCF Assessment Objective (AO)", "prefix"],
    [4, "Reciprocal AOs"],
    [5, "SCF Defined Parameters (SDP)", "prefix"],
    [6, "PPTDF Applicability"],
    [7, "SCR CAP Assessment Rigor (AR)"],
    [8, "SCF Assessment Objective (AO) Origin(s)"],
  ]);

  const rows: ObjectiveRow[] = [];

  eachDataRow(file, objectives, 1, (row) => {
    const id = text(row, 2);

    if (!id) return;

    rows.push({
      id,
      controlId: text(row, 1),
      text: text(row, 3),
      parameters: optional(text(row, 5)),
      pptdf: pptdfOf(text(row, 6)),
      rigor: rigorOf(text(row, 7)),
      origins: splitIds(text(row, 8)),
      reciprocal: splitIds(text(row, 4)),
    });
  });

  return rows;
}

/** A grouping column whose merged cells hold the value only once: carry it down (6.3). */
function carried() {
  let last = "";

  return (value: string) => {
    if (value) last = value;

    return last;
  };
}

function readRisks(file: string, catalog: Worksheet) {
  checkHeaders(file, catalog, 7, [
    [1, "Risk Grouping"],
    [2, "Risk #"],
    [4, "Risk*", "prefix"],
    [5, "IF THE CONTROL FAILS, RISK THAT THE ORGANIZATION IS EXPOSED TO IS:"],
    [6, "NIST CSF Function"],
  ]);

  const rows: RiskRow[] = [];
  const grouping = carried();

  eachDataRow(file, catalog, 7, (row) => {
    const id = text(row, 2);
    const group = grouping(text(row, 1));

    if (!/^R-[A-Z]+-\d+$/.test(id)) return;

    rows.push({
      id,
      grouping: group,
      name: text(row, 4),
      description: text(row, 5),
      csfFunction: csfFunctionOf(text(row, 6)),
    });
  });

  return rows;
}

const THREAT_KINDS = new Map<string, ThreatRow["kind"]>([
  ["Natural Threat", "natural"],
  ["Man-Made Threat", "man_made"],
]);

function readThreats(file: string, catalog: Worksheet) {
  checkHeaders(file, catalog, 7, [
    [1, "Threat Grouping"],
    [2, "Threat #"],
    [3, "Threat*", "prefix"],
    [4, "Threat Description"],
  ]);

  const rows: ThreatRow[] = [];
  const grouping = carried();

  eachDataRow(file, catalog, 7, (row) => {
    const id = text(row, 2);
    const group = grouping(text(row, 1));

    if (!/^(?:NT|MT)-\d+$/.test(id)) return;

    const kind = THREAT_KINDS.get(group);

    if (!kind) throw new Error(`unknown threat grouping "${group}"`);

    rows.push({ id, kind, grouping: group, name: text(row, 3), description: text(row, 4) });
  });

  return rows;
}

/**
 * Old control ids, from `READ THIS` only (6.3): columns A to C map a legacy id to its control
 * (a cell with several legacy ids is a merge), and columns E to G a deprecated control to the
 * one it was merged into. A control that kept its id has a row too, so a move between releases
 * can map every old id through this table.
 */
function readAliases(file: string, readThis: Worksheet) {
  checkHeaders(file, readThis, 3, [
    [1, "SCF Control"],
    [2, "New SCF #"],
    [3, "Legacy SCF #"],
    [5, "Deprecated SCF Control Name"],
    [6, "Legacy SCF #"],
    [7, "Merged Into New SCF #"],
  ]);

  const rows: AliasRow[] = [];

  eachDataRow(file, readThis, 3, (row) => {
    const controlId = text(row, 2);
    const legacy = text(row, 3);

    if (controlId && !legacy.startsWith("N/A")) {
      const ids = splitIds(legacy);
      const kind = ids.length > 1 ? "merged" : "renumbered";

      for (const legacyId of ids) rows.push({ legacyId, controlId, kind });
    }

    const merged = text(row, 7);

    for (const legacyId of merged ? splitIds(text(row, 6)) : []) {
      for (const into of splitIds(merged)) {
        rows.push({ legacyId, controlId: into, kind: "merged" });
      }
    }
  });

  const seen = new Set<string>();

  return rows.filter((row) => {
    const key = `${row.legacyId}\n${row.controlId}`;

    if (seen.has(key)) return false;

    seen.add(key);

    return true;
  });
}

export async function readScf(path: string, file: string): Promise<ScfCatalog> {
  const workbook = new ExcelJS.Workbook();

  await workbook.xlsx.readFile(path);

  const main = workbook.worksheets.find((candidate) => /^SCF \d{4}\.\d+$/.test(candidate.name));

  if (!main) throw new SourceError(file, "missing the SCF release sheet");

  const scfVersion = main.name.slice(4);
  const { controls, controlErl } = readControls(file, main);

  const evidence = readEvidenceRequests(
    file,
    requireSheet(file, workbook, `Evidence Request List ${scfVersion}`),
  );

  const risks = readRisks(file, requireSheet(file, workbook, "Risk Catalog"));
  const threats = readThreats(file, requireSheet(file, workbook, "Threat Catalog"));

  const controlRisks: ControlRiskRow[] = readLikelihoods(
    file,
    main,
    "Risk",
    risks.map((risk) => risk.id),
  ).map(({ controlId, id, likelihood }) => ({ controlId, riskId: id, likelihood }));

  const controlThreats: ControlThreatRow[] = readLikelihoods(
    file,
    main,
    "Threat",
    threats.map((threat) => threat.id),
  ).map(({ controlId, id, likelihood }) => ({ controlId, threatId: id, likelihood }));

  const erlKeys = new Set(evidence.links.map((link) => `${link.erlId}\n${link.controlId}`));
  const mainKeys = new Set(controlErl.map((link) => `${link.erlId}\n${link.controlId}`));

  if (erlKeys.size !== mainKeys.size || [...mainKeys].some((key) => !erlKeys.has(key))) {
    throw new SourceError(file, "the ERL sheet and the SCF sheet link different controls");
  }

  return {
    scfVersion,
    domains: readDomains(file, requireSheet(file, workbook, "SCF Domains & Principles")),
    controls,
    aliases: readAliases(file, requireSheet(file, workbook, "READ THIS")),
    objectives: readObjectives(
      file,
      requireSheet(file, workbook, `Assessment Objectives ${scfVersion}`),
    ),
    evidenceRequests: evidence.requests,
    evidenceRequestControls: evidence.links,
    risks,
    controlRisks,
    threats,
    controlThreats,
    frameworks: readFrameworks(file, requireSheet(file, workbook, "Focal Documents (FD)")),
  };
}
