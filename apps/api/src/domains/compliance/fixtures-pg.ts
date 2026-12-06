import type { Pool } from "pg";

/**
 * A small catalog release and a workspace for the compliance integration tests: a SOC 2 focal
 * document whose criteria reach the controls the phase 1 adapters name (spec 9.5, 9.8, 9.9), with
 * their ERL items. Real ids, a fixture release id, and clean-up of only the rows it wrote.
 */

export const FIXTURE_FDI = "general-aicpa-tsc-2017";

interface FixtureControl {
  readonly id: string;
  readonly domain: string;
  readonly weight: number;
  readonly cadence: string | null;
  readonly erl: readonly string[];
}

export const FIXTURE_CONTROLS: readonly FixtureControl[] = [
  { id: "IAC-02", domain: "IAC", weight: 10, cadence: "annual", erl: [] },
  { id: "GOV-02", domain: "GOV", weight: 10, cadence: "quarterly", erl: ["E-GOV-01.16"] },
  { id: "HRS-05", domain: "HRS", weight: 8, cadence: "annual", erl: ["E-HRS-17"] },
  { id: "HRS-08.2", domain: "HRS", weight: 6, cadence: "annual", erl: ["E-HRS-18"] },
  { id: "HRS-06.1", domain: "HRS", weight: 6, cadence: "annual", erl: ["E-HRS-22"] },
  { id: "SAT-04", domain: "SAT", weight: 7, cadence: "annual", erl: ["E-SAT-02", "E-SAT-04"] },
  { id: "HRS-12", domain: "HRS", weight: 8, cadence: "annual", erl: ["E-HRS-19"] },
  { id: "IAC-04.2", domain: "IAC", weight: 9, cadence: "annual", erl: ["E-HRS-19"] },
  { id: "RSK-09", domain: "RSK", weight: 9, cadence: "annual", erl: ["E-RSK-04"] },
  { id: "RSK-11", domain: "RSK", weight: 8, cadence: "annual", erl: ["E-RSK-03"] },
  { id: "RSK-17", domain: "RSK", weight: 8, cadence: "annual", erl: ["E-RSK-03"] },
  { id: "GOV-04.2", domain: "GOV", weight: 7, cadence: "annual", erl: ["E-GOV-06"] },
  { id: "TPM-10", domain: "TPM", weight: 8, cadence: "annual", erl: ["E-TPM-02"] },
  { id: "TPM-15", domain: "TPM", weight: 8, cadence: "annual", erl: ["E-TPM-03"] },
];

/** SOC 2 criteria: code, sort, mapped, and their links (control, relationship, strength). */
export const FIXTURE_REQUIREMENTS: readonly {
  readonly code: string;
  readonly links: readonly (readonly [string, string, number])[];
}[] = [
  {
    code: "CC1.4",
    links: [
      ["HRS-05", "subset_of", 5],
      ["HRS-08.2", "intersects_with", 5],
      ["HRS-06.1", "intersects_with", 5],
      ["SAT-04", "intersects_with", 5],
      ["HRS-12", "intersects_with", 5],
      ["IAC-04.2", "intersects_with", 5],
    ],
  },
  {
    code: "CC3.2",
    links: [
      ["RSK-09", "equal", 5],
      ["RSK-11", "intersects_with", 5],
      ["RSK-17", "intersects_with", 5],
      ["GOV-04.2", "intersects_with", 5],
    ],
  },
  {
    code: "CC6.1",
    links: [
      ["IAC-02", "subset_of", 10],
      ["GOV-02", "intersects_with", 5],
    ],
  },
  { code: "CC6.1-POF1", links: [["IAC-02", "intersects_with", 5]] },
  {
    code: "CC9.2",
    links: [
      ["TPM-10", "intersects_with", 5],
      ["TPM-15", "intersects_with", 5],
    ],
  },
  { code: "A1.2", links: [["RSK-09", "intersects_with", 5]] },
  { code: "CC9.9", links: [] },
];

/** Loads the fixture release as published, newest of all. */
export async function seedCatalog(pool: Pool, releaseId: string) {
  await pool.query(
    `INSERT INTO scf_release (id, scf_version, strm_version, manifest_sha256, importer_version,
       status, published_at)
     VALUES ($1, '2026.3', '2026.3', 'fixture', 1, 'published', now() + interval '1 day')`,
    [releaseId],
  );

  const domains = [...new Set(FIXTURE_CONTROLS.map((control) => control.domain))];

  for (const [sort, code] of domains.entries()) {
    // oxlint-disable-next-line no-await-in-loop -- a few fixture rows.
    await pool.query(
      `INSERT INTO scf_domain (release_id, code, name, principle, intent, sort)
       VALUES ($1, $2, $2, 'Principle', 'Intent', $3)`,
      [releaseId, code, sort],
    );
  }

  for (const control of FIXTURE_CONTROLS) {
    // oxlint-disable-next-line no-await-in-loop -- a few fixture rows.
    await pool.query(
      `INSERT INTO scf_control (release_id, id, domain_code, name, description, question, weight,
         cadence, scrm_tiers, compensating_ids, maturity, baselines, legacy_ids)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '{}', '{}', '{}', '{}', '{}')`,
      [
        releaseId,
        control.id,
        control.domain,
        `Control ${control.id}`,
        `What ${control.id} requires.`,
        `Does the organization meet ${control.id}?`,
        control.weight,
        control.cadence,
      ],
    );

    // oxlint-disable-next-line no-await-in-loop -- as above.
    await pool.query(
      `INSERT INTO scf_assessment_objective (release_id, id, control_id, text, origins, reciprocal)
       VALUES ($1, $2, $3, 'Determine if it is met.', '{}', '{}')`,
      [releaseId, `${control.id}_A01`, control.id],
    );
  }

  const requests = [...new Set(FIXTURE_CONTROLS.flatMap((control) => control.erl))];

  for (const id of requests) {
    // oxlint-disable-next-line no-await-in-loop -- a few fixture rows.
    await pool.query(
      `INSERT INTO scf_evidence_request (release_id, id, area, artifact, description)
       VALUES ($1, $2, 'Area', $3, 'An artifact.')`,
      [releaseId, id, `Artifact ${id}`],
    );
  }

  for (const control of FIXTURE_CONTROLS) {
    for (const erl of control.erl) {
      // oxlint-disable-next-line no-await-in-loop -- a few fixture rows.
      await pool.query(
        `INSERT INTO scf_evidence_request_control (release_id, erl_id, control_id) VALUES ($1, $2, $3)`,
        [releaseId, erl, control.id],
      );
    }
  }

  await pool.query(
    `INSERT INTO scf_risk (release_id, id, grouping, name, description)
     VALUES ($1, 'R-AC-1', 'Access', 'Inability to maintain access', 'A risk.')`,
    [releaseId],
  );
  await pool.query(
    `INSERT INTO scf_control_risk (release_id, control_id, risk_id, likelihood)
     VALUES ($1, 'IAC-02', 'R-AC-1', 'likely')`,
    [releaseId],
  );
  await pool.query(
    `INSERT INTO scf_framework (release_id, id, name) VALUES ($1, $2, 'AICPA TSC 2017')`,
    [releaseId, FIXTURE_FDI],
  );

  for (const [sort, requirement] of FIXTURE_REQUIREMENTS.entries()) {
    const id = `${FIXTURE_FDI}:${requirement.code}`;

    // oxlint-disable-next-line no-await-in-loop -- a few fixture rows.
    await pool.query(
      `INSERT INTO scf_requirement (release_id, id, framework_id, source_id, name, text, sort,
         text_source, mapped, content_sha256)
       VALUES ($1, $2, $3, $4, $5, 'The criterion.', $6, 'aicpa', $7, 'fixture')`,
      [
        releaseId,
        id,
        FIXTURE_FDI,
        requirement.code,
        `Criterion ${requirement.code}`,
        sort,
        requirement.links.length > 0,
      ],
    );

    for (const [control, relationship, strength] of requirement.links) {
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await pool.query(
        `INSERT INTO scf_requirement_control (release_id, requirement_id, control_id, relationship,
           strength)
         VALUES ($1, $2, $3, $4, $5)`,
        [releaseId, id, control, relationship, strength],
      );
    }
  }
}

export interface FixtureMember {
  readonly userId: string;
  readonly role: "owner" | "admin" | "member";
  readonly name: string;
  readonly email: string;
}

/** A workspace with members and their users. */
export async function seedWorkspace(
  pool: Pool,
  workspaceId: string,
  members: readonly FixtureMember[],
) {
  await pool.query(
    `INSERT INTO workspace (id, name, slug, website, "createdAt")
     VALUES ($1, 'Fixture', $1, 'https://fixture.example', now())`,
    [workspaceId],
  );

  for (const member of members) {
    // oxlint-disable-next-line no-await-in-loop -- a few fixture rows.
    await pool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, true, now(), now())`,
      [member.userId, member.name, member.email],
    );

    // oxlint-disable-next-line no-await-in-loop -- as above.
    await pool.query(
      `INSERT INTO member (id, "organizationId", "userId", role, "createdAt")
       VALUES ($1, $2, $3, $4, now())`,
      [`mem_${member.userId}`, workspaceId, member.userId, member.role],
    );
  }
}

/** Removes the rows the fixtures wrote: the workspace cascades to every workspace table. */
export async function dropFixtures(
  pool: Pool,
  input: {
    readonly workspaceIds: readonly string[];
    readonly releaseId: string;
    readonly userIds: readonly string[];
  },
) {
  await pool.query("DELETE FROM workflow_event WHERE workspace_id = ANY($1)", [input.workspaceIds]);
  await pool.query("DELETE FROM workspace WHERE id = ANY($1)", [input.workspaceIds]);
  await pool.query('DELETE FROM "user" WHERE id = ANY($1)', [input.userIds]);

  for (const table of [
    "scf_requirement_control",
    "scf_requirement",
    "scf_framework",
    "scf_control_risk",
    "scf_risk",
    "scf_evidence_request_control",
    "scf_evidence_request",
    "scf_assessment_objective",
    "scf_control",
    "scf_domain",
    "scf_release",
  ]) {
    const column = table === "scf_release" ? "id" : "release_id";

    // oxlint-disable-next-line no-await-in-loop -- children before parents.
    await pool.query(`DELETE FROM ${table} WHERE ${column} = $1`, [input.releaseId]);
  }
}
