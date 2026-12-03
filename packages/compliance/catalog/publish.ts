import type { Db } from "@comp/core/db";
import { Schema } from "effect";
import { type CatalogCounts, type CatalogRelease, countsOf } from "./rows.ts";

/**
 * Publishes a release into the `scf_*` tables (spec 6.2 step 5). One transaction inserts parents
 * first in batches of 500, checks the counts, then sets `status = published`. A retry with the
 * same manifest and importer version verifies the counts and writes nothing; a changed manifest
 * or importer under the same release id fails. Server-only.
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export const BATCH = 500;

/** `scf-<SCF version>-strm-<STRM version>-r<revision>`. */
export const RELEASE_ID = /^scf-(\d{4}\.\d+)-strm-(\d{4}\.\d+)-r([1-9]\d*)$/;

export class CatalogPublishError extends Schema.TaggedError<CatalogPublishError>()(
  "CatalogPublishError",
  { message: Schema.String },
) {}

export interface PublishInput {
  readonly releaseId: string;
  readonly manifestSha256: string;
  readonly importerVersion: number;
}

export interface Published {
  readonly releaseId: string;
  /** False when the release was already published and only verified. */
  readonly written: boolean;
  readonly counts: CatalogCounts;
}

/** The release id's versions, checked against the release. */
export function releaseVersions(releaseId: string, release: CatalogRelease) {
  const match = RELEASE_ID.exec(releaseId);

  if (!match) {
    throw new CatalogPublishError({
      message: `release id "${releaseId}" is not scf-<version>-strm-<version>-r<n>`,
    });
  }

  if (match[1] !== release.scfVersion || match[2] !== release.strmVersion) {
    throw new CatalogPublishError({
      message: `release id "${releaseId}" does not name SCF ${release.scfVersion} and STRM ${release.strmVersion}`,
    });
  }

  return { scfVersion: release.scfVersion, strmVersion: release.strmVersion };
}

async function inBatches<T, R>(rows: readonly T[], insert: (batch: T[]) => Promise<R>) {
  for (let offset = 0; offset < rows.length; offset += BATCH) {
    // oxlint-disable-next-line no-await-in-loop -- one transaction runs one statement at a time.
    await insert(rows.slice(offset, offset + BATCH));
  }
}

const count = async (rows: Promise<{ n: number }>) => (await rows).n;

async function insertRows(tx: Tx, release: CatalogRelease, release_id: string) {
  const sql = tx.sql.public;

  // The SQL builder takes storage column names.
  await inBatches(release.domains, (batch) =>
    tx.execute(sql.scf_domain.insert(batch.map((row) => ({ release_id, ...row }))).build()),
  );

  await inBatches(release.controls, (batch) =>
    tx.execute(
      sql.scf_control
        .insert(
          batch.map((row) => ({
            release_id,
            id: row.id,
            domain_code: row.domainCode,
            parent_id: row.parentId,
            name: row.name,
            description: row.description,
            question: row.question,
            weight: row.weight,
            pptdf: row.pptdf,
            csf_function: row.csfFunction,
            cadence: row.cadence,
            scrm_tiers: row.scrmTiers,
            risk_if_missing: row.riskIfMissing,
            compensating_ids: row.compensatingIds,
            maturity: [...row.maturity],
            baselines: row.baselines,
            orphaned: row.orphaned,
            legacy_ids: row.legacyIds,
          })),
        )
        .build(),
    ),
  );

  await inBatches(release.aliases, (batch) =>
    tx.execute(
      sql.scf_control_alias
        .insert(
          batch.map((row) => ({
            release_id,
            legacy_id: row.legacyId,
            control_id: row.controlId,
            kind: row.kind,
          })),
        )
        .build(),
    ),
  );

  await inBatches(release.objectives, (batch) =>
    tx.execute(
      sql.scf_assessment_objective
        .insert(
          batch.map((row) => ({
            release_id,
            id: row.id,
            control_id: row.controlId,
            text: row.text,
            parameters: row.parameters,
            pptdf: row.pptdf,
            rigor: row.rigor,
            origins: row.origins,
            reciprocal: row.reciprocal,
          })),
        )
        .build(),
    ),
  );

  await inBatches(release.evidenceRequests, (batch) =>
    tx.execute(
      sql.scf_evidence_request.insert(batch.map((row) => ({ release_id, ...row }))).build(),
    ),
  );

  await inBatches(release.evidenceRequestControls, (batch) =>
    tx.execute(
      sql.scf_evidence_request_control
        .insert(batch.map((row) => ({ release_id, erl_id: row.erlId, control_id: row.controlId })))
        .build(),
    ),
  );

  await inBatches(release.risks, (batch) =>
    tx.execute(
      sql.scf_risk
        .insert(
          batch.map((row) => ({
            release_id,
            id: row.id,
            grouping: row.grouping,
            name: row.name,
            description: row.description,
            csf_function: row.csfFunction,
          })),
        )
        .build(),
    ),
  );

  await inBatches(release.controlRisks, (batch) =>
    tx.execute(
      sql.scf_control_risk
        .insert(
          batch.map((row) => ({
            release_id,
            control_id: row.controlId,
            risk_id: row.riskId,
            likelihood: row.likelihood,
          })),
        )
        .build(),
    ),
  );

  await inBatches(release.threats, (batch) =>
    tx.execute(sql.scf_threat.insert(batch.map((row) => ({ release_id, ...row }))).build()),
  );

  await inBatches(release.controlThreats, (batch) =>
    tx.execute(
      sql.scf_control_threat
        .insert(
          batch.map((row) => ({
            release_id,
            control_id: row.controlId,
            threat_id: row.threatId,
            likelihood: row.likelihood,
          })),
        )
        .build(),
    ),
  );

  await inBatches(release.frameworks, (batch) =>
    tx.execute(
      sql.scf_framework
        .insert(
          batch.map((row) => ({
            release_id,
            id: row.id,
            name: row.name,
            geography: row.geography,
            source: row.source,
            publisher_url: row.publisherUrl,
            column_header: row.columnHeader,
          })),
        )
        .build(),
    ),
  );

  await inBatches(release.requirements, (batch) =>
    tx.execute(
      sql.scf_requirement
        .insert(
          batch.map((row) => ({
            release_id,
            id: row.id,
            framework_id: row.frameworkId,
            source_id: row.sourceId,
            name: row.name,
            text: row.text,
            parent_source_id: row.parentSourceId,
            sort: row.sort,
            text_source: row.textSource,
            mapped: row.mapped,
            content_sha256: row.contentSha256,
          })),
        )
        .build(),
    ),
  );

  await inBatches(release.requirementControls, (batch) =>
    tx.execute(
      sql.scf_requirement_control
        .insert(
          batch.map((row) => ({
            release_id,
            requirement_id: row.requirementId,
            control_id: row.controlId,
            relationship: row.relationship,
            strength: row.strength,
            notes: row.notes,
          })),
        )
        .build(),
    ),
  );
}

/** The rows each table holds for a release. */
export async function storedCounts(tx: Tx, releaseId: string): Promise<CatalogCounts> {
  const orm = tx.orm.public;
  const where = { releaseId };

  return {
    scf_domain: await count(orm.ScfDomain.where(where).aggregate((a) => ({ n: a.count() }))),
    scf_control: await count(orm.ScfControl.where(where).aggregate((a) => ({ n: a.count() }))),
    scf_control_alias: await count(
      orm.ScfControlAlias.where(where).aggregate((a) => ({ n: a.count() })),
    ),
    scf_assessment_objective: await count(
      orm.ScfAssessmentObjective.where(where).aggregate((a) => ({ n: a.count() })),
    ),
    scf_evidence_request: await count(
      orm.ScfEvidenceRequest.where(where).aggregate((a) => ({ n: a.count() })),
    ),
    scf_evidence_request_control: await count(
      orm.ScfEvidenceRequestControl.where(where).aggregate((a) => ({ n: a.count() })),
    ),
    scf_risk: await count(orm.ScfRisk.where(where).aggregate((a) => ({ n: a.count() }))),
    scf_control_risk: await count(
      orm.ScfControlRisk.where(where).aggregate((a) => ({ n: a.count() })),
    ),
    scf_threat: await count(orm.ScfThreat.where(where).aggregate((a) => ({ n: a.count() }))),
    scf_control_threat: await count(
      orm.ScfControlThreat.where(where).aggregate((a) => ({ n: a.count() })),
    ),
    scf_framework: await count(orm.ScfFramework.where(where).aggregate((a) => ({ n: a.count() }))),
    scf_requirement: await count(
      orm.ScfRequirement.where(where).aggregate((a) => ({ n: a.count() })),
    ),
    scf_requirement_control: await count(
      orm.ScfRequirementControl.where(where).aggregate((a) => ({ n: a.count() })),
    ),
  };
}

function countProblems(stored: CatalogCounts, expected: CatalogCounts) {
  return Object.entries(expected).flatMap(([table, rows]) => {
    const held = Object.entries(stored).find(([name]) => name === table)?.[1];

    return held === rows ? [] : [`${table} holds ${String(held)}, expected ${rows}`];
  });
}

export async function publishRelease(
  db: Db,
  release: CatalogRelease,
  input: PublishInput,
): Promise<Published> {
  const versions = releaseVersions(input.releaseId, release);
  const expected = countsOf(release);

  return db.transaction(async (tx) => {
    // One loader per release id at a time; a second waits, then verifies.
    await tx.query(
      tx.raw
        .sql`SELECT pg_advisory_xact_lock(hashtextextended(${`catalog:${input.releaseId}`}, 0))::text AS locked`
        .returnsRow({ locked: "pg/text@1" })
        .build(),
    );

    const existing = await tx.orm.public.ScfRelease.where({ id: input.releaseId }).first();

    if (existing) {
      if (
        existing.manifestSha256 !== input.manifestSha256 ||
        existing.importerVersion !== input.importerVersion
      ) {
        throw new CatalogPublishError({
          message: `release ${input.releaseId} was published from other sources or another importer; make a new revision`,
        });
      }

      if (existing.status !== "published") {
        throw new CatalogPublishError({
          message: `release ${input.releaseId} is ${existing.status}, not published`,
        });
      }

      const problems = countProblems(await storedCounts(tx, input.releaseId), expected);

      if (problems.length > 0) {
        throw new CatalogPublishError({
          message: `release ${input.releaseId}: ${problems.join("; ")}`,
        });
      }

      return { releaseId: input.releaseId, written: false, counts: expected };
    }

    await tx.orm.public.ScfRelease.create({
      id: input.releaseId,
      ...versions,
      manifestSha256: input.manifestSha256,
      importerVersion: input.importerVersion,
      status: "loading",
    });

    await insertRows(tx, release, input.releaseId);

    const problems = countProblems(await storedCounts(tx, input.releaseId), expected);

    if (problems.length > 0) {
      throw new CatalogPublishError({
        message: `release ${input.releaseId}: ${problems.join("; ")}`,
      });
    }

    await tx.orm.public.ScfRelease.where({ id: input.releaseId }).update({
      status: "published",
      publishedAt: new Date(),
    });

    return { releaseId: input.releaseId, written: true, counts: expected };
  });
}
