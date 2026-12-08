import type { Actor } from "../../records/record-writes.ts";
import { notFound } from "../context.ts";
import { type ComplianceDeps, complianceRead } from "../context-pg.ts";
import { frameworkOf } from "./framework-reads-pg.ts";

/**
 * A framework's requirements for the agent's `list_requirements` (ADR 0067): each with its code,
 * parent, source, whether it is removed, mapped and scored, and its live links to controls. A
 * removed requirement is listed only when asked for.
 */

export interface RequirementsFilter {
  /** A framework id or key. */
  readonly framework: string;
  readonly includeRemoved?: boolean | undefined;
}

export function requirementReads(deps: ComplianceDeps) {
  const read = complianceRead(deps);

  return {
    requirements: (actor: Actor, filter: RequirementsFilter) =>
      read(actor, "list requirements", async ({ tx, caller }) => {
        const { workspaceId } = caller;
        const framework = await frameworkOf(tx, workspaceId, filter.framework);

        if (!framework) throw notFound("framework");

        const rows = (
          await tx.orm.public.Requirement.where({ workspaceId, frameworkId: framework.id })
            .select("id", "code", "name", "parentCode", "source", "removedAt", "mapped", "scored")
            .orderBy((row) => row.sort.asc())
            .all()
        ).filter((row) => filter.includeRemoved === true || row.removedAt === null);

        const ids = rows.map((row) => row.id);

        const links =
          ids.length === 0
            ? []
            : await tx.orm.public.RequirementControl.where({ workspaceId })
                .where((row) => row.requirementId.in(ids))
                .where((row) => row.removedAt.isNull())
                .select("requirementId", "controlId", "relationship", "strength", "source")
                .all();

        const controlIds = [...new Set(links.map((link) => link.controlId))];

        const controls =
          controlIds.length === 0
            ? []
            : await tx.orm.public.Control.where({ workspaceId })
                .where((row) => row.id.in(controlIds))
                .select("id", "scfId", "name")
                .all();

        const byId = new Map(controls.map((control) => [control.id, control]));

        return {
          framework: {
            id: framework.id,
            key: framework.key,
            name: framework.name,
            source: framework.source,
            status: framework.status,
          },
          requirements: rows.map((row) => ({
            id: row.id,
            code: row.code,
            name: row.name,
            parent_code: row.parentCode,
            source: row.source,
            removed: row.removedAt !== null,
            mapped: row.mapped,
            scored: row.scored,
            links: links
              .filter((link) => link.requirementId === row.id)
              .flatMap((link) => {
                const control = byId.get(link.controlId);

                return control
                  ? [
                      {
                        control_id: control.id,
                        code: control.scfId,
                        name: control.name,
                        source: link.source,
                        relationship: link.relationship,
                        strength: link.strength,
                      },
                    ]
                  : [];
              })
              .toSorted((a, b) => a.code.localeCompare(b.code)),
          })),
        };
      }),
  };
}
