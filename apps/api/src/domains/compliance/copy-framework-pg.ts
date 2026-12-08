import type { Soc2Profile, SupportedFramework } from "@comp/compliance/frameworks";
import { ID_PREFIXES } from "@comp/core/ids";
import type { DbTx } from "../../platform/txid.ts";
import { type AdoptedControl, evidenceRows, FREQUENCY_RANK, requirementRows } from "./adoption.ts";
import type { ComplianceDeps } from "./context-pg.ts";

const json = <T>(value: T) => JSON.stringify(value);

const TEXT = "pg/text@1";
const BOOL = "pg/bool@1";

/**
 * Steps 2 to 5 of adoption (spec 6.6): requirements, controls, links and evidence, upserted on
 * their natural keys, so a restore keeps every member edit. Adoption never overwrites an edited
 * or custom row and never brings back a removed requirement or link (ADR 0067).
 */
export async function copyFramework(
  tx: DbTx,
  deps: Pick<ComplianceDeps, "newId">,
  input: {
    readonly workspaceId: string;
    readonly frameworkId: string;
    readonly releaseId: string;
    readonly framework: SupportedFramework;
    readonly profiles: readonly Soc2Profile[];
  },
) {
  const { workspaceId, frameworkId, releaseId, framework } = input;

  const catalog = await tx.orm.public.ScfRequirement.where({ releaseId })
    .where((row) => row.frameworkId.in([...framework.fdis]))
    .select("id", "frameworkId", "sourceId", "name", "text", "sort", "mapped")
    .all();

  const requirements = requirementRows(framework, catalog, input.profiles);

  if (requirements.length > 0) {
    const rows = json(
      requirements.map((row) => ({
        id: deps.newId(ID_PREFIXES.requirement),
        workspace_id: workspaceId,
        framework_id: frameworkId,
        catalog_id: row.catalogId,
        code: row.code,
        name: row.name,
        text: row.text,
        parent_code: row.parentCode,
        sort: row.sort,
        mapped: row.mapped,
        scored: row.scored,
      })),
    );

    // An edited requirement keeps its text; `removed_at` and `source` never change here.
    // `rescoreFramework` sets `mapped` and `scored` after the copy.
    await tx.execute(
      tx.raw.sql`INSERT INTO requirement (id, workspace_id, framework_id, catalog_id, code, name,
          "text", parent_code, sort, mapped, scored)
        SELECT r.id, r.workspace_id, r.framework_id, r.catalog_id, r.code, r.name, r."text",
               r.parent_code, r.sort, r.mapped, r.scored
          FROM jsonb_to_recordset(${rows}::jsonb) AS r(id text, workspace_id text,
               framework_id text, catalog_id text, code text, name text, "text" text,
               parent_code text, sort int, mapped boolean, scored boolean)
        ON CONFLICT (framework_id, catalog_id) DO UPDATE SET code = EXCLUDED.code,
          name = EXCLUDED.name, "text" = EXCLUDED."text", parent_code = EXCLUDED.parent_code,
          sort = EXCLUDED.sort
        WHERE requirement.edited_at IS NULL`
        .affectedCount()
        .build(),
    );
  }

  const catalogIds = catalog.map((row) => row.id);

  const links =
    catalogIds.length === 0
      ? []
      : await tx.orm.public.ScfRequirementControl.where({ releaseId })
          .where((row) => row.requirementId.in(catalogIds))
          .select("controlId")
          .all();

  const copied = await copyCatalogControls(tx, deps, {
    workspaceId,
    releaseId,
    scfIds: [...new Set(links.map((link) => link.controlId))],
  });

  // A removed requirement gets no links; a removed or edited link stays as it is.
  await tx.execute(
    tx.raw.sql`INSERT INTO requirement_control (workspace_id, requirement_id, control_id,
        relationship, strength)
      SELECT ${workspaceId}, r.id, c.id, src.relationship, src.strength
        FROM scf_requirement_control src
        JOIN requirement r ON r.framework_id = ${frameworkId} AND r.catalog_id = src.requirement_id
        JOIN control c ON c.workspace_id = ${workspaceId} AND c.scf_id = src.control_id
       WHERE src.release_id = ${releaseId} AND r.removed_at IS NULL
      ON CONFLICT (requirement_id, control_id) DO UPDATE SET
        relationship = EXCLUDED.relationship, strength = EXCLUDED.strength
      WHERE requirement_control.edited_at IS NULL AND requirement_control.removed_at IS NULL
        AND requirement_control.source = 'catalog'`
      .affectedCount()
      .build(),
  );

  return copied;
}

/**
 * Copies SCF controls of a release into a workspace with their evidence items: each ERL item that
 * names one of them, and an `ATT-<scf id>` item for a control with no ERL item (spec 6.6). An
 * edited or custom control or item keeps its text. A control and an item are linked only when
 * this copy creates one of them, so an evidence link a member removed stays removed. Adoption
 * and linking an SCF control that the workspace does not hold yet (ADR 0067) both use it.
 */
export async function copyCatalogControls(
  tx: DbTx,
  deps: Pick<ComplianceDeps, "newId">,
  input: {
    readonly workspaceId: string;
    readonly releaseId: string;
    readonly scfIds: readonly string[];
  },
) {
  const { workspaceId, releaseId, scfIds } = input;

  if (scfIds.length === 0) return { items: [], controls: [] };

  const scfControls = await tx.orm.public.ScfControl.where({ releaseId })
    .where((row) => row.id.in([...scfIds]))
    .select("id", "domainCode", "name", "description", "question", "weight", "cadence")
    .all();

  const newControls = new Set<string>();

  if (scfControls.length > 0) {
    // An existing control keeps its status, owner and notes; the catalog text follows the release
    // unless a member edited it.
    const rows = json(
      scfControls.map((control) => ({
        id: deps.newId(ID_PREFIXES.control),
        workspace_id: workspaceId,
        release_id: releaseId,
        scf_id: control.id,
        domain_code: control.domainCode,
        name: control.name,
        description: control.description,
        question: control.question,
        weight: control.weight,
        cadence: control.cadence,
      })),
    );

    const written = await tx.query(
      tx.raw.sql`INSERT INTO control (id, workspace_id, release_id, scf_id, domain_code, name,
          description, question, weight, cadence, created_at, updated_at)
        SELECT r.id, r.workspace_id, r.release_id, r.scf_id, r.domain_code, r.name,
               r.description, r.question, r.weight, r.cadence, now(), now()
          FROM jsonb_to_recordset(${rows}::jsonb) AS r(id text, workspace_id text,
               release_id text, scf_id text, domain_code text, name text, description text,
               question text, weight int, cadence text)
        ON CONFLICT (workspace_id, scf_id) DO UPDATE SET release_id = EXCLUDED.release_id,
          domain_code = EXCLUDED.domain_code, name = EXCLUDED.name,
          description = EXCLUDED.description, question = EXCLUDED.question,
          weight = EXCLUDED.weight, cadence = EXCLUDED.cadence, updated_at = now()
        WHERE control.edited_at IS NULL AND control.source = 'catalog'
        RETURNING id, (xmax = 0) AS inserted`
        .returnsRow({ id: TEXT, inserted: BOOL })
        .build(),
    );

    for (const row of written) if (row.inserted) newControls.add(row.id);
  }

  const controls: AdoptedControl[] = await tx.orm.public.Control.where({ workspaceId })
    .where((row) => row.scfId.in([...scfIds]))
    .select("id", "scfId", "name", "description", "question", "cadence")
    .all();

  const erlLinks = await tx.orm.public.ScfEvidenceRequestControl.where({ releaseId })
    .where((row) => row.controlId.in([...scfIds]))
    .select("erlId", "controlId")
    .all();

  const erlIds = [...new Set(erlLinks.map((link) => link.erlId))];

  const requests =
    erlIds.length === 0
      ? []
      : await tx.orm.public.ScfEvidenceRequest.where({ releaseId })
          .where((row) => row.id.in(erlIds))
          .select("id", "artifact", "description")
          .all();

  const items = evidenceRows(
    controls,
    requests,
    erlLinks.map((link) => ({ erlId: link.erlId, scfId: link.controlId })),
  );

  if (items.length === 0) return { items, controls };

  const ranks = json(FREQUENCY_RANK);

  const itemRows = json(
    items.map((item) => ({
      id: deps.newId(ID_PREFIXES.evidence),
      workspace_id: workspaceId,
      code: item.code,
      name: item.name,
      description: item.description,
      frequency: item.frequency,
    })),
  );

  // An existing item keeps its owner, pause and not-applicable reason, and the shorter frequency;
  // an edited or custom item keeps its text too.
  const writtenItems = await tx.query(
    tx.raw.sql`INSERT INTO evidence (id, workspace_id, code, name, description, frequency,
        created_at, updated_at)
      SELECT r.id, r.workspace_id, r.code, r.name, r.description, r.frequency, now(), now()
        FROM jsonb_to_recordset(${itemRows}::jsonb) AS r(id text, workspace_id text, code text,
             name text, description text, frequency text)
      ON CONFLICT (workspace_id, code) DO UPDATE SET name = EXCLUDED.name,
        description = EXCLUDED.description,
        frequency = CASE
          WHEN (${ranks}::jsonb ->> EXCLUDED.frequency)::int < (${ranks}::jsonb ->> evidence.frequency)::int
          THEN EXCLUDED.frequency ELSE evidence.frequency END,
        updated_at = now()
      WHERE evidence.edited_at IS NULL AND evidence.source = 'catalog'
      RETURNING code, (xmax = 0) AS inserted`
      .returnsRow({ code: TEXT, inserted: BOOL })
      .build(),
  );

  const newItems = new Set([...writtenItems].flatMap((row) => (row.inserted ? [row.code] : [])));

  const pairs = json(
    items.flatMap((item) =>
      item.controlIds
        .filter((controlId) => newItems.has(item.code) || newControls.has(controlId))
        .map((controlId) => ({ code: item.code, control_id: controlId })),
    ),
  );

  await tx.execute(
    tx.raw.sql`INSERT INTO evidence_control (workspace_id, evidence_id, control_id)
      SELECT ${workspaceId}, e.id, p.control_id
        FROM jsonb_to_recordset(${pairs}::jsonb) AS p(code text, control_id text)
        JOIN evidence e ON e.workspace_id = ${workspaceId} AND e.code = p.code
      ON CONFLICT (evidence_id, control_id) DO NOTHING`
      .affectedCount()
      .build(),
  );

  return { items, controls };
}
