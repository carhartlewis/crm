import {
  frameworkByKey,
  scoredRequirementIds,
  type Soc2Profile,
  type SupportedFramework,
} from "@comp/compliance/frameworks";
import { Soc2Profile as Soc2ProfileSchema } from "@comp/core/compliance";
import { DEDUPE_KEYS } from "@comp/core/events";
import { ID_PREFIXES } from "@comp/core/ids";
import { Schema } from "effect";
import type { DbTx } from "../../platform/txid.ts";
import { adoptedProfiles, supportedFrameworks } from "./adoption.ts";
import type { ComplianceStoreService } from "./compliance-store.ts";
import { invalid, notFound, requireManager } from "./context.ts";
import { type ComplianceDeps, complianceRead, complianceWrite } from "./context-pg.ts";
import { copyFramework } from "./copy-framework-pg.ts";
import { provisionFrameworkRecords } from "./framework-records-pg.ts";

/**
 * The Postgres adapter of `ComplianceStore` (spec 6.6): adoption copies the framework's
 * requirements, the controls they reach, the requirement links and the evidence items in one
 * transaction, and keeps every member edit.
 */

const json = <T>(value: T) => JSON.stringify(value);

const isSoc2Profile = Schema.is(Soc2ProfileSchema);

/** The newest published catalog release. */
async function newestRelease(tx: DbTx) {
  return tx.orm.public.ScfRelease.where({ status: "published" })
    .orderBy((row) => row.publishedAt.desc({ nulls: "last" }))
    .first();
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

export function pgComplianceStore(deps: ComplianceDeps): ComplianceStoreService {
  const write = complianceWrite(deps);
  const read = complianceRead(deps);

  return {
    supported: (actor) => read(actor, "supported frameworks", async () => supportedFrameworks()),

    adopt: (actor, input) =>
      write(actor, "adopt framework", async ({ tx, caller, now, event, run }) => {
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
          { tx, caller, now, event, run },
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
      }),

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
      }),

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
      }),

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
      }),
  };
}
