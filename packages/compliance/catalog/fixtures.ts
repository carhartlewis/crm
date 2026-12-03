import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";

/**
 * Small workbooks in the layout of the SCF and STRM files, for tests of the readers and each
 * data rule of 6.3. Test support only.
 */

export async function fixtureDir() {
  return mkdtemp(join(tmpdir(), "comp-catalog-"));
}

export const STRM_HEADER = [
  "FDE #",
  "FDE Name",
  "Focal Document Element (FDE) Description",
  "STRM\nRationale",
  "STRM\nRelationship",
  "SCF Control",
  "SCF #",
  "Secure Controls Framework (SCF)\nControl Description",
  "Strength of Relationship",
  "Notes",
  "Legacy\nSCF #",
];

/** One STRM row: FDE #, name, text, relationship, SCF #, strength; the rest is filled in. */
export type StrmRow = readonly [
  id: string,
  name: string,
  text: string,
  relationship: string,
  scf: string,
  strength: number | string | null,
];

export interface StrmFixture {
  readonly rows: readonly StrmRow[];
  readonly header?: readonly string[];
  readonly reference?: string;
  /** Cells to set after the rows, such as a date cell: `[address, value]`. */
  readonly cells?: readonly (readonly [string, Date | string])[];
}

export async function writeStrm(path: string, fixture: StrmFixture) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Mapping");

  sheet.getRow(1).getCell(1).value = "NIST IR 8477-Based Set Theory Relationship Mapping (STRM)";
  sheet.getRow(2).getCell(1).value = "Reference Document:";
  sheet.getRow(2).getCell(2).value =
    fixture.reference ?? "Secure Controls Framework (SCF) version 2026.3";
  (fixture.header ?? STRM_HEADER).forEach((header, index) => {
    sheet.getRow(5).getCell(index + 1).value = header;
  });

  fixture.rows.forEach(([id, name, text, relationship, scf, strength], index) => {
    const row = sheet.getRow(6 + index);

    row.getCell(1).value = id;
    row.getCell(2).value = name;
    row.getCell(3).value = text;
    row.getCell(4).value = "Functional";
    row.getCell(5).value = relationship;
    row.getCell(6).value = scf === "N/A" ? "N/A" : `Control ${scf}`;
    row.getCell(7).value = scf;
    row.getCell(8).value = "Mechanisms exist.";
    row.getCell(9).value = strength;
  });

  for (const [address, value] of fixture.cells ?? []) sheet.getCell(address).value = value;

  await workbook.xlsx.writeFile(path);
}

/** The baseline headers of the SCF sheet, in their columns 37 to 47. */
const BASELINE_HEADERS = [
  "SCF\nSCRMS",
  "SCF\nCORE\nAI-Enabled Operations",
  "SCF\nCORE\nAI Model Deployment",
  "SCF\nCORE\nESP Level 1\nFoundational",
  "SCF\nCORE\nESP Level 2\nCritical Infrastructure",
  "SCF\nCORE\nESP Level 3\nAdvanced Threats",
  "SCF\nCORE\nFundamentals",
  "SCF\nCORE\nMergers, Acquisitions & Divestitures (MA&D)",
  "SCF\nCORE\nMSO Level 1\nInitial Public Draft",
  "SCF\nCORE\nMSO Level 2\nInitial Public Draft",
  "SCF\nCORE\nMSO Level 3\nInitial Public Draft",
];

const MAIN_HEADERS: readonly (readonly [column: number, header: string])[] = [
  [1, "SCF Domain"],
  [2, "SCF Control"],
  [3, "SCF #"],
  [4, "Secure Controls Framework (SCF)\nControl Description"],
  [5, "Legacy\nSCF #"],
  [6, "Conformity Validation\nCadence"],
  [7, "Evidence Request List (ERL) #"],
  [13, "SCF Control Question"],
  [14, "Relative Control Weighting"],
  [15, "PPTDF\nApplicability"],
  [16, "NIST CSF\nFunction Grouping"],
  [17, "SCRM Focus\n\nTIER 1\nSTRATEGIC"],
  [18, "SCRM Focus\n\nTIER 2\nOPERATIONAL"],
  [19, "SCRM Focus\n\nTIER 3\nTACTICAL"],
  [20, "Risk if Primary Control\nNot Implemented"],
  [21, "Possible Compensating Control #1"],
  [25, "Possible Compensating Control #2"],
  [29, "SCR-CMM Level 0\nNot Performed"],
  [30, "SCR-CMM Level 1\nPerformed Informally"],
  [31, "SCR-CMM Level 2\nPlanned & Tracked"],
  [32, "SCR-CMM Level 3\nWell Defined"],
  [33, "SCR-CMM Level 4\nQuantitatively Controlled"],
  [34, "SCR-CMM Level 5\nContinuously Improving"],
  [35, "Orphaned Controls (no STRM mappings)"],
  [36, "SCF\nCommunity Derived"],
];

export interface ScfControlFixture {
  readonly id: string;
  readonly name: string;
  readonly legacy: string;
  readonly erl: string;
  readonly weight: number;
  /** Likelihood of `R-AC-1`, `R-AC-2`, `NT-1` and `MT-1`. */
  readonly likelihoods: readonly [string, string, string, string];
}

export const SCF_CONTROLS: readonly ScfControlFixture[] = [
  {
    id: "GOV-01",
    name: "Governance Policy",
    legacy: "NONE",
    erl: "E-GOV-01",
    weight: 10,
    likelihoods: ["Likely", "Unlikely", "Possible", "Unlikely"],
  },
  {
    id: "GOV-01.1",
    name: "Steering Committee",
    legacy: "GOV-01\nGOV-02",
    erl: "E-GOV-01\nE-GOV-02",
    weight: 5,
    likelihoods: ["Possible", "Possible", "Unlikely", "Likely"],
  },
  {
    id: "IAC-02",
    name: "Identification & Authentication",
    legacy: "IAC-02",
    erl: "",
    weight: 9,
    likelihoods: ["Unlikely", "Likely", "Unlikely", "Unlikely"],
  },
];

/** An SCF workbook with three controls, two domains, two risks and two threats. */
export async function writeScf(path: string) {
  const workbook = new ExcelJS.Workbook();

  const readThis = workbook.addWorksheet("READ THIS");

  const readRows = [
    [
      "SCF Control",
      "New SCF #",
      "Legacy SCF #",
      "",
      "Deprecated SCF Control Name",
      "Legacy SCF #",
      "Merged Into\nNew SCF #",
    ],
    ["Governance Policy", "GOV-01", "N/A - New Control", "", "Old Committee", "GOV-09", "GOV-01.1"],
    ["Steering Committee", "GOV-01.1", "GOV-01\nGOV-02"],
    ["Identification & Authentication", "IAC-02", "IAC-02"],
  ];

  readRows.forEach((values, index) => {
    values.forEach((value, column) => {
      readThis.getRow(3 + index).getCell(column + 1).value = value;
    });
  });

  const domains = workbook.addWorksheet("SCF Domains & Principles");

  const domainRows = [
    [
      "#",
      "SCF Domain",
      "SCF Identifier",
      "Security, Compliance & Resilience (SCR) Principles",
      "Principle Intent",
    ],
    ["1", "Governance", "GOV", "Govern the program.", "Organizations govern."],
    ["2", "Identification & Authentication", "IAC", "Identify users.", "Organizations identify."],
  ];

  domainRows.forEach((values, index) => {
    values.forEach((value, column) => {
      domains.getRow(1 + index).getCell(column + 1).value = value;
    });
  });

  const focal = workbook.addWorksheet("Focal Documents (FD)");

  const focalRows = [
    [
      "Geography",
      "SCF Column Header",
      "Focal Document Identifier (FDI)",
      "Source",
      "Focal Document Name (FDN)",
      "Focal Document Source (FDS)",
    ],
    [
      "General",
      "Test\nFramework",
      "general-test-1",
      "Test",
      "Test Framework",
      "https://example.com/test",
    ],
  ];

  focalRows.forEach((values, index) => {
    values.forEach((value, column) => {
      focal.getRow(1 + index).getCell(column + 1).value = value;
    });
  });

  const main = workbook.addWorksheet("SCF 2026.3");

  for (const [column, header] of MAIN_HEADERS) main.getRow(1).getCell(column).value = header;

  BASELINE_HEADERS.forEach((header, index) => {
    main.getRow(1).getCell(37 + index).value = header;
  });

  const likelihoodHeaders = ["Risk\nR-AC-1", "Risk\nR-AC-2", "Threat\nNT-1", "Threat\nMT-1"];

  likelihoodHeaders.forEach((header, index) => {
    main.getRow(1).getCell(321 + index).value = header;
  });

  SCF_CONTROLS.forEach((control, index) => {
    const row = main.getRow(2 + index);

    row.getCell(1).value = "Governance";
    row.getCell(2).value = control.name;
    row.getCell(3).value = control.id;
    row.getCell(4).value = `Mechanisms exist for ${control.name}.`;
    row.getCell(5).value = control.legacy;
    row.getCell(6).value = index === 0 ? "Annual" : "Semi-Annual";
    row.getCell(7).value = control.erl;
    row.getCell(13).value = `Does the organization have ${control.name}?`;
    row.getCell(14).value = control.weight;
    row.getCell(15).value = "Process";
    row.getCell(16).value = "Govern";
    row.getCell(17).value = "x";
    row.getCell(19).value = index === 0 ? "x" : "";
    row.getCell(21).value = index === 1 ? "GOV-01" : "N/A";
    row.getCell(25).value = "N/A";

    for (let level = 0; level < 6; level += 1) row.getCell(29 + level).value = `Level ${level}`;

    row.getCell(35).value = index === 2 ? "ORPHANED CONTROL" : "";
    row.getCell(43).value = index === 0 ? control.id : "";
    control.likelihoods.forEach((value, column) => {
      row.getCell(321 + column).value = value;
    });
  });

  const erl = workbook.addWorksheet("Evidence Request List 2026.3");

  const erlRows = [
    [
      "#",
      "ERL #",
      "Area of Focus",
      "ERL Artifact",
      "Evidence Request List (ERL) Artifact Description",
      "SCF  Control Mappings",
    ],
    [
      "1",
      "E-GOV-01",
      "Governance",
      "Charter",
      "Documented evidence of a charter.",
      "GOV-01\nGOV-01.1",
    ],
    ["2", "E-GOV-02", "Governance", "Minutes", "Documented evidence of minutes.", "GOV-01.1"],
  ];

  erlRows.forEach((values, index) => {
    values.forEach((value, column) => {
      erl.getRow(1 + index).getCell(column + 1).value = value;
    });
  });

  const objectives = workbook.addWorksheet("Assessment Objectives 2026.3");

  const objectiveRows = [
    [
      "SCF #",
      "SCF AO #",
      "SCF Assessment Objective (AO)\nIn addition to policies",
      "Reciprocal\nAOs",
      "SCF Defined Parameters (SDP)\n[recommended minimums]",
      "PPTDF\nApplicability",
      "SCR CAP\nAssessment\nRigor (AR)",
      "SCF Assessment Objective (AO) Origin(s)",
    ],
    ["GOV-01", "GOV-01_A01", "a policy exists.", "", "", "Process", "1", "SCF Created"],
    [
      "IAC-02",
      "IAC-02_A01",
      "users are identified.",
      "GOV-01_A01",
      "annually",
      "Technology",
      "NIST 800-171",
      "53A_R5_IA-02\n171A_3.5.1",
    ],
  ];

  objectiveRows.forEach((values, index) => {
    values.forEach((value, column) => {
      objectives.getRow(1 + index).getCell(column + 1).value = value;
    });
  });

  const risks = workbook.addWorksheet("Risk Catalog");

  const riskHeader = [
    "Risk Grouping",
    "Risk #",
    "Old Risk #",
    "Risk*\nNote",
    "IF THE CONTROL FAILS, RISK THAT THE ORGANIZATION IS EXPOSED TO IS:",
    "NIST CSF \nFunction",
  ];

  riskHeader.forEach((value, column) => {
    risks.getRow(7).getCell(column + 1).value = value;
  });

  risks.getRow(8).values = [
    "Access Control",
    "R-AC-1",
    "R-AC-1",
    "Lost Accountability",
    "Actions cannot be traced.",
    "Protect",
  ];
  risks.getRow(9).values = [
    "",
    "R-AC-2",
    "R-AC-2",
    "Excessive Privilege",
    "Users keep privileges.",
    "Protect",
  ];
  risks.mergeCells("A8:A9");
  risks.getRow(11).values = ["Note: These are POSSIBLE risks.", "Note: These are POSSIBLE risks."];
  risks.mergeCells("A11:E11");

  const threats = workbook.addWorksheet("Threat Catalog");
  const threatHeader = ["Threat Grouping", "Threat #", "Threat*", "Threat Description"];

  threatHeader.forEach((value, column) => {
    threats.getRow(7).getCell(column + 1).value = value;
  });

  threats.getRow(8).values = ["Natural Threat", "NT-1", "Drought", "Water runs out."];
  threats.getRow(9).values = ["Man-Made Threat", "MT-1", "Sabotage", "Someone breaks things."];

  await workbook.xlsx.writeFile(path);
}
