import {
  FRAMEWORKS,
  frameworkByKey,
  scoredRequirementIds,
  SOC2_PROFILES,
  type Soc2Profile,
  type SupportedFramework,
} from "@comp/compliance/frameworks";
import { AlreadyAdopted } from "@comp/core/api";
import { Soc2Profile as Soc2ProfileSchema } from "@comp/core/compliance";
import { DEDUPE_KEYS } from "@comp/core/events";
import { ID_PREFIXES } from "@comp/core/ids";
import { Context, Effect, Layer, Schema } from "effect";
import {
  adoptedProfiles,
  type AdoptedControl,
  evidenceRows,
  FREQUENCY_RANK,
  requirementRows,
} from "./compliance/adoption.ts";
import { provisionFrameworkRecords } from "./compliance/framework-records.ts";
import { ComplianceKit } from "./compliance/ComplianceKit.ts";
import {
  type ComplianceDeps,
  type ComplianceError,
  complianceRead,
  complianceWrite,
  invalid,
  notFound,
  requireManager,
  txidOf,
} from "./compliance/context.ts";
import type { Actor } from "./record-writes.ts";
import type { DbTx } from "./txid.ts";

/**
 * Frameworks (spec 6.6): adopt, restore, archive, order and SOC 2 profiles. Owners and admins
 * only. Adoption copies the framework's requirements, the controls they reach, the requirement
 * links and the evidence items in one transaction, and keeps every member edit.
 */

export interface SupportedInfo {
  readonly key: string;
  readonly name: string;
  readonly fdis: readonly string[];
  readonly scoreUnit: SupportedFramework["scoreUnit"];
  readonly profiles?: readonly Soc2Profile[];
}

type TxIdResult = Effect.Effect<{ readonly txid: number }, ComplianceError>;

export interface ComplianceService {
  readonly supported: (actor: Actor) => Effect.Effect<readonly SupportedInfo[], ComplianceError>;
  readonly adopt: (
    actor: Actor,
    input: { readonly key: string; readonly profiles?: readonly Soc2Profile[] | undefined },
  ) => Effect.Effect<
    { readonly id: string; readonly txid: number },
    ComplianceError | AlreadyAdopted
  >;
  readonly order: (actor: Actor, ids: readonly string[]) => TxIdResult;
  readonly updateProfiles: (
    actor: Actor,
    id: string,
    profiles: readonly Soc2Profile[],
  ) => TxIdResult;
  readonly archive: (actor: Actor, id: string) => TxIdResult;
}

const json = <T>(value: T) => JSON.stringify(value);

export function supportedFrameworks(): SupportedInfo[] {
  return FRAMEWORKS.map(
    (framework: SupportedFramework): SupportedInfo =>
      framework.profiles
        ? {
            key: framework.key,
            name: framework.name,
            fdis: framework.fdis,
            scoreUnit: framework.scoreUnit,
            profiles: SOC2_PROFILES,
          }
        : {
            key: framework.key,
            name: framework.name,
            fdis: framework.fdis,
            scoreUnit: framework.scoreUnit,
          },
  );
}

const isSoc2Profile = Schema.is(Soc2ProfileSchema);

/** The newest published catalog release. */
async function newestRelease(tx: DbTx) {
  return tx.orm.public.ScfRelease.where({ status: "published" })
    .orderBy((row) => row.publishedAt.desc({ nulls: "last" }))
    .first();
}

/**
 * Steps 2 to 5 of adoption (spec 6.6): requirements, controls, links and evidence, upserted on
 * their natural keys, so a restore keeps every member edit.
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
          sort = EXCLUDED.sort, mapped = EXCLUDED.mapped, scored = EXCLUDED.scored`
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

  const scfIds = [...new Set(links.map((link) => link.controlId))];

  const scfControls =
    scfIds.length === 0
      ? []
      : await tx.orm.public.ScfControl.where({ releaseId })
          .where((row) => row.id.in(scfIds))
          .select("id", "domainCode", "name", "description", "question", "weight", "cadence")
          .all();

  if (scfControls.length > 0) {
    // An existing control keeps its status, owner and notes; the catalog text follows the release.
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

    await tx.execute(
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
          weight = EXCLUDED.weight, cadence = EXCLUDED.cadence, updated_at = now()`
        .affectedCount()
        .build(),
    );
  }

  await tx.execute(
    tx.raw.sql`INSERT INTO requirement_control (workspace_id, requirement_id, control_id,
        relationship, strength)
      SELECT ${workspaceId}, r.id, c.id, src.relationship, src.strength
        FROM scf_requirement_control src
        JOIN requirement r ON r.framework_id = ${frameworkId} AND r.catalog_id = src.requirement_id
        JOIN control c ON c.workspace_id = ${workspaceId} AND c.scf_id = src.control_id
       WHERE src.release_id = ${releaseId}
      ON CONFLICT (requirement_id, control_id) DO UPDATE SET
        relationship = EXCLUDED.relationship, strength = EXCLUDED.strength`
      .affectedCount()
      .build(),
  );

  const controls: AdoptedControl[] =
    scfIds.length === 0
      ? []
      : await tx.orm.public.Control.where({ workspaceId })
          .where((row) => row.scfId.in(scfIds))
          .select("id", "scfId", "name", "description", "question", "cadence")
          .all();

  const erlLinks =
    scfIds.length === 0
      ? []
      : await tx.orm.public.ScfEvidenceRequestControl.where({ releaseId })
          .where((row) => row.controlId.in(scfIds))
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

  // An existing item keeps its owner, pause and not-applicable reason, and the shorter frequency.
  await tx.execute(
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
        updated_at = now()`
      .affectedCount()
      .build(),
  );

  const pairs = json(
    items.flatMap((item) =>
      item.controlIds.map((controlId) => ({ code: item.code, control_id: controlId })),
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

/** Rewrites `requirement.scored` for a SOC 2 framework's profiles (spec 6.6, Profiles). */
async function rescore(
  tx: DbTx,
  workspaceId: string,
  frameworkId: string,
  framework: SupportedFramework,
  profiles: readonly Soc2Profile[],
) {
  const rows = await tx.orm.public.Requirement.where({ workspaceId, frameworkId })
    .select("id", "code", "mapped")
    .all();

  const scored = scoredRequirementIds(
    framework,
    rows.map((row) => ({ id: row.id, code: row.code, parentId: null, mapped: row.mapped })),
    profiles,
  );

  await tx.execute(
    tx.raw
      .sql`UPDATE requirement SET scored = id IN (SELECT jsonb_array_elements_text(${json([...scored])}::jsonb))
      WHERE workspace_id = ${workspaceId} AND framework_id = ${frameworkId}`
      .affectedCount()
      .build(),
  );
}

export function makeCompliance(deps: ComplianceDeps): ComplianceService {
  const write = complianceWrite(deps);
  const read = complianceRead(deps);

  return {
    supported: (actor) => read(actor, "supported frameworks", async () => supportedFrameworks()),

    adopt: (actor, input) =>
      write(actor, "adopt framework", async ({ tx, caller, now, event }) => {
        requireManager(caller, "adopt frameworks");

        const framework = frameworkByKey(input.key);

        if (!framework) throw invalid("That framework is not supported.");

        const picked = adoptedProfiles(framework, input.profiles);

        if (picked === null) throw invalid("Only SOC 2 takes profiles.");

        const { workspaceId } = caller;

        await tx.execute(
          tx.raw.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`adopt:${workspaceId}`}, 0))`
            .affectedCount()
            .build(),
        );

        const existing = await tx.orm.public.Framework.where({
          workspaceId,
          key: framework.key,
        }).first();

        if (existing?.status === "active") return { kind: "already" as const };

        const release = await newestRelease(tx);

        if (!release) throw invalid("The control catalog is not loaded yet.");

        // A restore keeps the profiles it had unless new ones are picked.
        const profiles =
          existing && input.profiles === undefined
            ? (adoptedProfiles(framework, existing.profiles.filter(isSoc2Profile)) ?? [])
            : picked;

        let id: string;

        if (existing) {
          id = existing.id;

          await tx.orm.public.Framework.where({ id }).update({
            status: "active",
            archivedAt: null,
            adoptedAt: now,
            adoptedById: caller.userId,
            releaseId: release.id,
            profiles: [...profiles],
          });
        } else {
          const last = await tx.orm.public.Framework.where({ workspaceId })
            .orderBy((row) => row.sort.desc())
            .first();

          id = deps.newId(ID_PREFIXES.framework);

          await tx.orm.public.Framework.create({
            id,
            workspaceId,
            releaseId: release.id,
            key: framework.key,
            fdis: [...framework.fdis],
            name: framework.name,
            scoreUnit: framework.scoreUnit,
            profiles: [...profiles],
            status: "active",
            sort: (last?.sort ?? -1) + 1,
            adoptedById: caller.userId,
            adoptedAt: now,
          });
        }

        const { items, controls } = await copyFramework(tx, deps, {
          workspaceId,
          frameworkId: id,
          releaseId: release.id,
          framework,
          profiles,
        });

        await provisionFrameworkRecords(
          { tx, caller, now, event },
          deps,
          release.id,
          items,
          controls,
        );

        await event({
          type: "framework.adopted",
          subjectId: id,
          payload: { key: framework.key },
          dedupeKey: DEDUPE_KEYS.adopt(id, now),
        });

        return { kind: "adopted" as const, id };
      }).pipe(
        Effect.flatMap(({ result, txid }) =>
          result.kind === "already"
            ? Effect.fail(new AlreadyAdopted({ message: "This framework is adopted already." }))
            : Effect.succeed({ id: result.id, txid }),
        ),
      ),

    order: (actor, ids) =>
      write(actor, "order frameworks", async ({ tx, caller, event }) => {
        requireManager(caller, "order frameworks");

        const rows = await tx.orm.public.Framework.where({ workspaceId: caller.workspaceId })
          .select("id", "key", "sort")
          .all();

        const known = new Set(rows.map((row) => row.id));

        if (new Set(ids).size !== ids.length || ids.some((id) => !known.has(id))) {
          throw invalid("List each of the workspace's frameworks once.");
        }

        const order = json(ids.map((id, sort) => ({ id, sort })));

        await tx.execute(
          tx.raw.sql`UPDATE framework f SET sort = r.sort
             FROM jsonb_to_recordset(${order}::jsonb) AS r(id text, sort int)
            WHERE f.id = r.id AND f.workspace_id = ${caller.workspaceId}`
            .affectedCount()
            .build(),
        );

        // A trust center lists frameworks in this order (spec 9.7).
        for (const row of rows) {
          if (ids.indexOf(row.id) === row.sort) continue;

          // oxlint-disable-next-line no-await-in-loop -- a few frameworks, in order.
          await event({
            type: "framework.reordered",
            subjectId: row.id,
            payload: { key: row.key },
          });
        }
      }).pipe(Effect.map(txidOf)),

    updateProfiles: (actor, id, profiles) =>
      write(actor, "update framework profiles", async ({ tx, caller }) => {
        requireManager(caller, "change SOC 2 profiles");

        const row = await tx.orm.public.Framework.where({
          workspaceId: caller.workspaceId,
          id,
        }).first();

        if (!row) throw notFound("framework");

        const framework = frameworkByKey(row.key);

        if (!framework?.profiles) throw invalid("Only SOC 2 takes profiles.");

        const picked = adoptedProfiles(framework, profiles) ?? [];

        await tx.orm.public.Framework.where({ id }).update({ profiles: [...picked] });
        await rescore(tx, caller.workspaceId, id, framework, picked);
      }).pipe(Effect.map(txidOf)),

    archive: (actor, id) =>
      write(actor, "archive framework", async ({ tx, caller, now, event }) => {
        requireManager(caller, "archive frameworks");

        const row = await tx.orm.public.Framework.where({
          workspaceId: caller.workspaceId,
          id,
        }).first();

        if (!row) throw notFound("framework");

        if (row.status === "archived") return;

        await tx.orm.public.Framework.where({ id }).update({ status: "archived", archivedAt: now });

        await event({ type: "framework.archived", subjectId: id, payload: { key: row.key } });
      }).pipe(Effect.map(txidOf)),
  };
}

export class Compliance extends Context.Service<Compliance, ComplianceService>()(
  "@comp/api/services/Compliance",
) {
  static readonly layer = Layer.effect(
    Compliance,
    Effect.gen(function* () {
      return makeCompliance(yield* ComplianceKit);
    }),
  ).pipe(Layer.provide(ComplianceKit.layer));
}
