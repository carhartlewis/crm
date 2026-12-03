import { FRAMEWORKS } from "../src/frameworks.ts";
import { type SourcesManifest, SOURCES_DIR } from "../src/sources.ts";
import { AICPA_FILE, type AicpaCriterion, decodeAicpa, joinAicpa, SOC2_FDI } from "./aicpa.ts";
import type { ExpectedCounts } from "./expected.ts";
import { type CatalogRelease, countsOf, type FocalDocument } from "./rows.ts";
import { readScf } from "./scf.ts";
import { readStrm } from "./strm.ts";

/**
 * Builds one release from the source files (spec 6.2 steps 1 to 3) and validates it (step 4).
 * Server-only: it reads the disk.
 */

export interface BuildOptions {
  /** The sources directory; tests pass a fixture directory. */
  readonly dir?: URL;
  /** Where a missing AICPA file is reported. */
  readonly log?: (line: string) => void;
}

/**
 * Reads every file the manifest lists. The manifest must name one SCF workbook and the STRM files
 * of its STRM version; the AICPA file is optional.
 */
export async function buildRelease(
  manifest: SourcesManifest,
  options: BuildOptions = {},
): Promise<CatalogRelease> {
  const dir = options.dir ?? SOURCES_DIR;
  const scfFiles = manifest.files.filter((entry) => entry.file.startsWith("scf/"));

  if (scfFiles.length !== 1 || !scfFiles[0]) {
    throw new Error("the manifest must name exactly one SCF workbook");
  }

  const scfFile = scfFiles[0].file;
  const scf = await readScf(new URL(scfFile, dir).pathname, scfFile);

  if (scf.scfVersion !== manifest.scfVersion) {
    throw new Error(
      `${scfFile}: SCF ${scf.scfVersion}, but the manifest says ${manifest.scfVersion}`,
    );
  }

  const controls = new Set(scf.controls.map((control) => control.id));

  const strmFiles = manifest.files
    .map((entry) => entry.file)
    .filter((file) => file.startsWith(`strm/${manifest.strmVersion}/`))
    .toSorted();

  const documents: FocalDocument[] = [];

  for (const file of strmFiles) {
    const path = new URL(file, dir).pathname;
    // oxlint-disable-next-line no-await-in-loop -- one workbook in memory at a time.
    const document = await readStrm(path, file, { scfVersion: scf.scfVersion, controls });

    documents.push(document);
  }

  const aicpaEntry = manifest.files.find((entry) => entry.file === AICPA_FILE);
  let criteria: readonly AicpaCriterion[] | null = null;

  if (aicpaEntry) {
    try {
      criteria = decodeAicpa(await Bun.file(new URL(AICPA_FILE, dir)).json());
    } catch (error) {
      throw new Error(`${AICPA_FILE}: ${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      });
    }
  } else if (documents.some((document) => document.fdi === SOC2_FDI)) {
    (options.log ?? console.log)(
      `${AICPA_FILE} is missing: SOC 2 loads with its STRM names and no text`,
    );
  }

  const joined = documents.map((document) =>
    document.fdi === SOC2_FDI && criteria ? joinAicpa(document, criteria) : document,
  );

  return {
    ...scf,
    strmVersion: manifest.strmVersion,
    requirements: joined.flatMap((document) => document.requirements),
    requirementControls: joined.flatMap((document) => document.links),
    documents: joined,
    aicpa: criteria !== null,
  };
}

/** Every reference between tables resolves, as the foreign keys will require. */
function referenceProblems(release: CatalogRelease) {
  const problems: string[] = [];
  const domains = new Set(release.domains.map((domain) => domain.code));
  const controls = new Set(release.controls.map((control) => control.id));
  const requests = new Set(release.evidenceRequests.map((request) => request.id));
  const risks = new Set(release.risks.map((risk) => risk.id));
  const threats = new Set(release.threats.map((threat) => threat.id));
  const frameworks = new Set(release.frameworks.map((framework) => framework.id));
  const requirements = new Set(release.requirements.map((requirement) => requirement.id));

  const check = (ok: boolean, problem: string) => {
    if (!ok) problems.push(problem);
  };

  for (const control of release.controls) {
    check(domains.has(control.domainCode), `control ${control.id}: unknown domain`);
  }

  for (const alias of release.aliases) {
    check(
      controls.has(alias.controlId),
      `alias ${alias.legacyId}: unknown control ${alias.controlId}`,
    );
  }

  for (const objective of release.objectives) {
    check(controls.has(objective.controlId), `objective ${objective.id}: unknown control`);
  }

  for (const link of release.evidenceRequestControls) {
    check(requests.has(link.erlId), `ERL link: unknown item ${link.erlId}`);
    check(controls.has(link.controlId), `ERL ${link.erlId}: unknown control ${link.controlId}`);
  }

  for (const link of release.controlRisks) {
    check(risks.has(link.riskId) && controls.has(link.controlId), `risk link ${link.riskId}`);
  }

  for (const link of release.controlThreats) {
    check(
      threats.has(link.threatId) && controls.has(link.controlId),
      `threat link ${link.threatId}`,
    );
  }

  for (const document of release.documents) {
    check(frameworks.has(document.fdi), `${document.file}: no focal document ${document.fdi}`);
  }

  check(requirements.size === release.requirements.length, "repeated requirement ids");

  return problems;
}

function unique<T>(rows: readonly T[], key: (row: T) => string, table: string) {
  const keys = new Set(rows.map(key));

  return keys.size === rows.length ? [] : [`${table}: repeated keys`];
}

/** Whether two count records differ, as lines that name each difference. */
function differences(
  label: string,
  actual: Readonly<Record<string, number>>,
  expected: Readonly<Record<string, number | undefined>>,
) {
  return Object.entries(expected).flatMap(([key, value]) =>
    value === undefined || actual[key] === value
      ? []
      : [`${label} ${key}: ${String(actual[key])}, expected ${value}`],
  );
}

/** SCF controls that a supported framework's links reach. */
export function frameworkControlCount(release: CatalogRelease, fdis: readonly string[]) {
  const ids = new Set(
    release.documents
      .filter((document) => fdis.includes(document.fdi))
      .flatMap((document) => document.links.map((link) => link.controlId)),
  );

  return ids.size;
}

/**
 * What stops the release from publishing. Empty when it is valid. With `expected`, the counts
 * must match it (spec 6.5); with the AICPA file, every SOC 2 requirement holds its name and text.
 */
export function validateRelease(release: CatalogRelease, expected: ExpectedCounts | null) {
  const problems = [
    ...referenceProblems(release),
    ...unique(release.domains, (row) => row.code, "scf_domain"),
    ...unique(release.controls, (row) => row.id, "scf_control"),
    ...unique(release.objectives, (row) => row.id, "scf_assessment_objective"),
    ...unique(release.evidenceRequests, (row) => row.id, "scf_evidence_request"),
    ...unique(release.frameworks, (row) => row.id, "scf_framework"),
    ...unique(
      release.requirementControls,
      (row) => `${row.requirementId}\n${row.controlId}`,
      "scf_requirement_control",
    ),
  ];

  const placeholder = release.requirements.filter((row) => row.text?.startsWith("For specific"));

  if (placeholder.length > 0)
    problems.push(`${placeholder.length} requirements hold the placeholder`);

  const soc2 = release.requirements.filter((row) => row.frameworkId === SOC2_FDI);

  if (release.aicpa) {
    const incomplete = soc2.filter(
      (row) => row.textSource !== "aicpa" || row.name === null || row.text === null,
    );

    if (incomplete.length > 0)
      problems.push(`${incomplete.length} SOC 2 requirements lack AICPA text`);
  }

  if (expected) {
    problems.push(...differences("count", countsOf(release), expected.tables));

    if (release.documents.length !== expected.documents) {
      problems.push(`${release.documents.length} STRM files, expected ${expected.documents}`);
    }

    for (const [fdi, stats] of Object.entries(expected.focal)) {
      const document = release.documents.find((candidate) => candidate.fdi === fdi);

      if (!document) problems.push(`no STRM file for ${fdi}`);
      else problems.push(...differences(fdi, document.stats, stats));
    }

    for (const framework of FRAMEWORKS) {
      const count = frameworkControlCount(release, framework.fdis);
      const want = expected.frameworkControls[framework.key];

      if (want !== undefined && count !== want) {
        problems.push(`${framework.key}: ${count} SCF controls, expected ${want}`);
      }
    }
  }

  return problems;
}
