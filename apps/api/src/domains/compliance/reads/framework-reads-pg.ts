import { controlCredit, requirementScore } from "@comp/compliance/score";
import {
  CONTROL_EVIDENCE_STATUSES,
  CONTROL_STATUSES,
  isOneOf,
  RELATIONSHIPS,
} from "@comp/core/compliance";
import { frameworkScoreIn } from "../../hub/writers/score-pg.ts";
import type { DbTx } from "../../../platform/txid.ts";
import { supportedFrameworks } from "../adoption.ts";
import type { Actor } from "../../records/record-writes.ts";
import { notFound } from "../context.ts";
import { type ComplianceDeps, complianceRead } from "../context-pg.ts";

/** Framework and control reads for the agent's `comp__` tools (spec 11), scored like the browser. */

export interface ControlFilter {
  readonly framework?: string | undefined;
  readonly state?: string | undefined;
  readonly ownerUserId?: string | undefined;
  readonly domain?: string | undefined;
  readonly limit?: number | undefined;
}

/** A framework of the workspace by id or key. */
export async function frameworkOf(tx: DbTx, workspaceId: string, idOrKey: string) {
  return (
    (await tx.orm.public.Framework.where({ workspaceId, id: idOrKey }).first()) ??
    (await tx.orm.public.Framework.where({ workspaceId, key: idOrKey }).first())
  );
}

/** The scored requirements that fall shortest, lowest share first. */
async function weakest(tx: DbTx, workspaceId: string, frameworkId: string, limit: number) {
  const requirements = await tx.orm.public.Requirement.where({
    workspaceId,
    frameworkId,
    scored: true,
    mapped: true,
  })
    .where((row) => row.removedAt.isNull())
    .select("id", "code", "name")
    .all();

  const ids = requirements.map((requirement) => requirement.id);

  const links =
    ids.length === 0
      ? []
      : await tx.orm.public.RequirementControl.where({ workspaceId })
          .where((row) => row.requirementId.in(ids))
          .where((row) => row.removedAt.isNull())
          .select("requirementId", "controlId", "relationship", "strength")
          .all();

  const controlIds = [...new Set(links.map((link) => link.controlId))];

  const controls =
    controlIds.length === 0
      ? []
      : await tx.orm.public.Control.where({ workspaceId })
          .where((row) => row.id.in(controlIds))
          .select("id", "scfId", "status", "evidenceStatus", "blockingSignals", "weight")
          .all();

  const byId = new Map(controls.map((control) => [control.id, control]));

  return requirements
    .flatMap((requirement) => {
      const own = links.filter((link) => link.requirementId === requirement.id);

      const result = requirementScore(
        own.flatMap((link) => {
          const control = byId.get(link.controlId);

          if (!control || !isOneOf(RELATIONSHIPS, link.relationship)) return [];

          return [
            {
              relationship: link.relationship,
              strength: link.strength,
              weight: control.weight,
              credit: controlCredit({
                status: isOneOf(CONTROL_STATUSES, control.status) ? control.status : "not_started",
                evidenceStatus: isOneOf(CONTROL_EVIDENCE_STATUSES, control.evidenceStatus)
                  ? control.evidenceStatus
                  : "none",
                blockingSignals: control.blockingSignals,
              }),
            },
          ];
        }),
      );

      if (result.score === null || result.met) return [];

      return [
        {
          id: requirement.id,
          code: requirement.code,
          name: requirement.name,
          share: Math.round(result.score * 1000) / 1000,
          controls: own.flatMap((link) => {
            const control = byId.get(link.controlId);

            return control && control.status !== "implemented" && control.status !== "inherited"
              ? [{ id: control.id, scf_id: control.scfId, status: control.status }]
              : [];
          }),
        },
      ];
    })
    .toSorted((a, b) => a.share - b.share || a.code.localeCompare(b.code))
    .slice(0, limit);
}

export function frameworkReads(deps: ComplianceDeps) {
  const read = complianceRead(deps);

  return {
    frameworks: (actor: Actor) =>
      read(actor, "list frameworks", async ({ tx, caller, run }) => {
        const rows = await tx.orm.public.Framework.where({ workspaceId: caller.workspaceId })
          .orderBy((row) => row.sort.asc())
          .all();

        const adopted = [];

        for (const row of rows) {
          const score =
            row.status === "active"
              ? // oxlint-disable-next-line no-await-in-loop -- a few frameworks, one after another.
                await run(frameworkScoreIn(tx, caller.workspaceId, row.id))
              : null;

          adopted.push({
            id: row.id,
            key: row.key,
            name: row.name,
            source: row.source,
            description: row.description,
            status: row.status,
            profiles: row.profiles,
            percent: score?.percent ?? null,
            met: score?.met ?? null,
            scored: score?.scored ?? null,
          });
        }

        return { adopted, supported: supportedFrameworks() };
      }),

    frameworkScore: (actor: Actor, idOrKey: string) =>
      read(actor, "framework score", async ({ tx, caller, run }) => {
        const framework = await frameworkOf(tx, caller.workspaceId, idOrKey);

        if (!framework) throw notFound("framework");

        const score = await run(frameworkScoreIn(tx, caller.workspaceId, framework.id));

        return {
          id: framework.id,
          key: framework.key,
          name: framework.name,
          percent: score.percent,
          met: score.met,
          scored: score.scored,
          weakest: await weakest(tx, caller.workspaceId, framework.id, 10),
        };
      }),

    controls: (actor: Actor, filter: ControlFilter) =>
      read(actor, "list controls", async ({ tx, caller }) => {
        const { workspaceId } = caller;
        let ids: Set<string> | null = null;

        if (filter.framework) {
          const framework = await frameworkOf(tx, workspaceId, filter.framework);

          if (!framework) throw notFound("framework");

          const requirements = await tx.orm.public.Requirement.where({
            workspaceId,
            frameworkId: framework.id,
          })
            .where((row) => row.removedAt.isNull())
            .select("id")
            .all();

          const links =
            requirements.length === 0
              ? []
              : await tx.orm.public.RequirementControl.where({ workspaceId })
                  .where((row) =>
                    row.requirementId.in(requirements.map((requirement) => requirement.id)),
                  )
                  .where((row) => row.removedAt.isNull())
                  .select("controlId")
                  .all();

          ids = new Set(links.map((link) => link.controlId));
        }

        const rows = await tx.orm.public.Control.where({ workspaceId, inScope: true })
          .select(
            "id",
            "scfId",
            "name",
            "domainCode",
            "status",
            "state",
            "evidenceStatus",
            "ownerUserId",
            "openSignals",
            "blockingSignals",
            "weight",
          )
          .orderBy((row) => row.scfId.asc())
          .all();

        const chosen = ids;

        return {
          controls: rows
            .filter(
              (row) =>
                (chosen === null || chosen.has(row.id)) &&
                (!filter.state || row.state === filter.state) &&
                (!filter.ownerUserId || row.ownerUserId === filter.ownerUserId) &&
                (!filter.domain || row.domainCode === filter.domain.toUpperCase()),
            )
            .slice(0, filter.limit ?? 100)
            .map((row) => ({
              id: row.id,
              scf_id: row.scfId,
              name: row.name,
              domain: row.domainCode,
              status: row.status,
              state: row.state,
              evidence_status: row.evidenceStatus,
              owner_user_id: row.ownerUserId,
              open_signals: row.openSignals,
              blocking_signals: row.blockingSignals,
              weight: row.weight,
            })),
        };
      }),
  };
}
