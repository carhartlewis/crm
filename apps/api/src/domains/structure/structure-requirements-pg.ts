import { invalid, requireManager } from "../compliance/context.ts";
import { type ComplianceDeps, complianceWrite } from "../compliance/context-pg.ts";
import { parentCodeIn, requirementCode, requirementFields } from "./structure-rules.ts";
import {
  frameworkChanged,
  liveCodes,
  liveRequirementOf,
  lockForLinks,
  requirementOf,
  settle,
} from "./structure-shared-pg.ts";
import type { StructureStoreService } from "./structure-store.ts";

/**
 * Changes, removals and restores of requirements on any framework (ADR 0067). A change to a
 * catalog requirement marks it edited, so adoption keeps it; a new code carries its children. A removal marks the requirement and
 * its live links with one time; a restore clears the requirement and the links with that time.
 */

export function requirementWrites(
  deps: ComplianceDeps,
): Pick<StructureStoreService, "updateRequirement" | "removeRequirement" | "restoreRequirement"> {
  const write = complianceWrite(deps);

  return {
    updateRequirement: (actor, id, input) =>
      write(actor, "update requirement", async (ctx) => {
        const { tx, caller, now } = ctx;

        requireManager(caller, "change a framework's requirements");

        const { requirement, framework } = await liveRequirementOf(tx, caller.workspaceId, id);
        const others = await liveCodes(tx, framework.id, id);
        const code = input.code === undefined ? requirement.code : requirementCode(input.code);

        if (code !== requirement.code && others.has(code)) {
          throw invalid(`This framework has a requirement with the code ${code}.`);
        }

        const fields = requirementFields(input);

        const next = {
          code,
          name: fields.name === undefined ? requirement.name : fields.name,
          text: fields.text === undefined ? requirement.text : fields.text,
          parentCode:
            fields.parentCode === undefined
              ? requirement.parentCode
              : parentCodeIn(fields.parentCode, code, others),
        };

        if (
          next.code === requirement.code &&
          next.name === requirement.name &&
          next.text === requirement.text &&
          next.parentCode === requirement.parentCode
        ) {
          return { updated: false };
        }

        // The requirements under it follow a new code, removed ones too, so a restore finds its
        // parent. A changed catalog child is marked edited, so adoption keeps its new parent. When
        // another live requirement keeps the old code (catalog codes repeat across focal
        // documents), the children still name a live requirement, so they stay.
        if (code !== requirement.code && !others.has(requirement.code)) {
          const children = { frameworkId: framework.id, parentCode: requirement.code };

          await tx.orm.public.Requirement.where({ ...children, source: "catalog" }).updateAll({
            parentCode: code,
            editedAt: now,
          });
          await tx.orm.public.Requirement.where({ ...children, source: "custom" }).updateAll({
            parentCode: code,
          });
        }

        await tx.orm.public.Requirement.where({ id }).update({
          ...next,
          editedAt: requirement.source === "catalog" ? now : requirement.editedAt,
        });

        await frameworkChanged(ctx, framework, "requirements");
        await settle(ctx, { frameworkIds: [framework.id] });

        return { updated: true };
      }),

    removeRequirement: (actor, id) =>
      write(actor, "remove requirement", async (ctx) => {
        const { tx, caller, now } = ctx;

        requireManager(caller, "change a framework's requirements");

        const { requirement, framework } = await requirementOf(tx, caller.workspaceId, id);

        if (requirement.removedAt !== null) return { removed: true as const };

        const links = await tx.orm.public.RequirementControl.where({ requirementId: id })
          .where((row) => row.removedAt.isNull())
          .select("controlId")
          .all();

        const controlIds = links.map((link) => link.controlId);

        await lockForLinks(ctx, controlIds);
        await tx.orm.public.Requirement.where({ id }).update({ removedAt: now });

        // Its live links go with it, marked with the same time, so a restore brings back these.
        await tx.orm.public.RequirementControl.where({ requirementId: id })
          .where((row) => row.removedAt.isNull())
          .updateAll({ removedAt: now });

        await frameworkChanged(ctx, framework, "requirements");
        await settle(ctx, { frameworkIds: [framework.id], controlIds });

        return { removed: true as const };
      }),

    restoreRequirement: (actor, id) =>
      write(actor, "restore requirement", async (ctx) => {
        const { tx, caller } = ctx;

        requireManager(caller, "change a framework's requirements");

        const { requirement, framework } = await requirementOf(tx, caller.workspaceId, id);
        const removedAt = requirement.removedAt;

        if (removedAt === null) return { restored: true as const };

        // Catalog codes may repeat across focal documents; a custom code stays unique.
        if (requirement.source === "custom") {
          const others = await liveCodes(tx, framework.id, id);

          if (others.has(requirement.code)) {
            throw invalid(
              `This framework has a live requirement with the code ${requirement.code}. Change that one's code first.`,
            );
          }
        }

        const links = await tx.orm.public.RequirementControl.where({
          requirementId: id,
          removedAt,
        })
          .select("controlId")
          .all();

        const controlIds = links.map((link) => link.controlId);

        await lockForLinks(ctx, controlIds);
        await tx.orm.public.Requirement.where({ id }).update({ removedAt: null });
        await tx.orm.public.RequirementControl.where({ requirementId: id, removedAt }).updateAll({
          removedAt: null,
        });

        await frameworkChanged(ctx, framework, "requirements");
        await settle(ctx, { frameworkIds: [framework.id], controlIds });

        return { restored: true as const };
      }),
  };
}
