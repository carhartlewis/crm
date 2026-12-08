import { frameworkByKey, SCORE_UNITS, type Soc2Profile } from "@comp/compliance/frameworks";
import { isOneOf, Soc2Profile as Soc2ProfileSchema } from "@comp/core/compliance";
import { Schema } from "effect";
import type { DbTx } from "../../platform/txid.ts";
import { catalogCodeOf } from "./adoption.ts";
import { rescoredRequirements } from "./rescore.ts";

/**
 * `rescoreFramework` (ADR 0067): rewrites `mapped` and `scored` for every requirement of a
 * framework after any change to its requirements or links, and after adoption and a change of
 * SOC 2 profiles. It writes only the rows that change.
 *
 * It holds the framework's structure lock until the transaction ends, so two writes to one
 * framework rescore one after the other and the later one reads what the earlier one committed.
 */

const json = <T>(value: T) => JSON.stringify(value);

const isSoc2Profile = Schema.is(Soc2ProfileSchema);

const TEXT = "pg/text@1";

/**
 * Takes a framework's structure lock until the transaction ends. Every write that changes a
 * framework's requirements or links takes it before reading them, and before locking controls;
 * `rescoreFramework` takes it again, which Postgres allows within one transaction.
 */
export async function lockFrameworkStructure(tx: DbTx, frameworkId: string) {
  await tx.execute(
    tx.raw.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`structure:${frameworkId}`}, 0))`
      .affectedCount()
      .build(),
  );
}

export async function rescoreFramework(tx: DbTx, workspaceId: string, frameworkId: string) {
  await lockFrameworkStructure(tx, frameworkId);

  const framework = await tx.orm.public.Framework.where({ workspaceId, id: frameworkId })
    .select("key", "releaseId", "scoreUnit", "profiles")
    .first();

  if (!framework) return;

  const requirements = await tx.orm.public.Requirement.where({ workspaceId, frameworkId })
    .select(
      "id",
      "code",
      "catalogId",
      "editedAt",
      "parentCode",
      "sort",
      "removedAt",
      "mapped",
      "scored",
    )
    .all();

  if (requirements.length === 0) return;

  const scoreUnit = isOneOf(SCORE_UNITS, framework.scoreUnit) ? framework.scoreUnit : "leaf";

  const catalogCodes =
    scoreUnit === "criterion" ? await editedCatalogCodes(tx, framework, requirements) : new Map();

  // The requirements with a live link to a control.
  const linked = await tx.query(
    tx.raw.sql`SELECT DISTINCT rc.requirement_id FROM requirement_control rc
        JOIN requirement r ON r.id = rc.requirement_id
       WHERE rc.workspace_id = ${workspaceId} AND r.framework_id = ${frameworkId}
         AND rc.removed_at IS NULL`
      .returnsRow({ requirement_id: TEXT })
      .build(),
  );

  const withLink = new Set([...linked].map((row) => row.requirement_id));
  const profiles: Soc2Profile[] = framework.profiles.filter(isSoc2Profile);

  const rescored = rescoredRequirements(
    scoreUnit,
    requirements.map((row) => ({
      id: row.id,
      code: row.code,
      catalogCode: row.catalogId === null ? null : (catalogCodes.get(row.id) ?? row.code),
      parentCode: row.parentCode,
      sort: row.sort,
      live: row.removedAt === null,
      linked: withLink.has(row.id),
    })),
    profiles,
  );

  const before = new Map(requirements.map((row) => [row.id, row]));

  const changed = rescored.filter((row) => {
    const old = before.get(row.id);

    return old?.mapped !== row.mapped || old.scored !== row.scored;
  });

  if (changed.length === 0) return;

  await tx.execute(
    tx.raw.sql`UPDATE requirement r SET mapped = c.mapped, scored = c.scored
       FROM jsonb_to_recordset(${json(changed)}::jsonb) AS c(id text, mapped boolean, scored boolean)
      WHERE r.id = c.id AND r.workspace_id = ${workspaceId}`
      .affectedCount()
      .build(),
  );
}

/**
 * The catalog codes of a framework's edited catalog requirements, by requirement id. An unedited
 * one still has its catalog code; an edited one may not, so it is read from its catalog row.
 */
async function editedCatalogCodes(
  tx: DbTx,
  framework: { readonly key: string; readonly releaseId: string | null },
  requirements: readonly {
    readonly id: string;
    readonly catalogId: string | null;
    readonly editedAt: Date | null;
  }[],
) {
  const codes = new Map<string, string>();
  const supported = frameworkByKey(framework.key);
  const edited = requirements.filter((row) => row.catalogId !== null && row.editedAt !== null);

  if (!supported || framework.releaseId === null || edited.length === 0) return codes;

  const catalogIds = edited.flatMap((row) => (row.catalogId === null ? [] : [row.catalogId]));

  const catalog = await tx.orm.public.ScfRequirement.where({ releaseId: framework.releaseId })
    .where((row) => row.id.in(catalogIds))
    .select("id", "frameworkId", "sourceId")
    .all();

  const codeOfCatalogId = new Map(catalog.map((row) => [row.id, catalogCodeOf(supported, row)]));

  for (const row of edited) {
    const code = row.catalogId === null ? undefined : codeOfCatalogId.get(row.catalogId);

    if (code !== undefined) codes.set(row.id, code);
  }

  return codes;
}
