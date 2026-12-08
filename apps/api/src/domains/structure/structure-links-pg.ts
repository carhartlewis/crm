import { CUSTOM_LINK_DEFAULTS, SCF_CONTROL_ID } from "@comp/core/compliance";
import { invalid, notFound, requireManager } from "../compliance/context.ts";
import { type ComplianceDeps, complianceWrite, type WriteCtx } from "../compliance/context-pg.ts";
import { copyCatalogControls } from "../compliance/copy-framework-pg.ts";
import { workspaceRelease } from "../hub/listeners/control-link/control-link-pg.ts";
import type { LinkedControl, LinkInput } from "./structure.ts";
import { oneToTen, relationshipOf } from "./structure-rules.ts";
import {
  frameworkChanged,
  liveRequirementOf,
  lockForLinks,
  requirementOf,
  settle,
} from "./structure-shared-pg.ts";
import type { StructureStoreService } from "./structure-store.ts";

/**
 * Links between requirements and controls (ADR 0067). A link names a control by id, by its code,
 * or by an SCF id: an SCF control the workspace does not hold yet is copied from the catalog with
 * its evidence items, as adoption copies it. An unlink marks the link removed.
 */

/** The workspace controls the references name, in order; copies SCF controls in when needed. */
export async function resolveControls(
  ctx: WriteCtx,
  deps: Pick<ComplianceDeps, "newId">,
  refs: readonly string[],
): Promise<LinkedControl[]> {
  const { tx, caller, run } = ctx;
  const { workspaceId } = caller;

  const find = async (ref: string) =>
    (await tx.orm.public.Control.where({ workspaceId, id: ref }).select("id", "scfId").first()) ??
    (await tx.orm.public.Control.where({ workspaceId, scfId: ref.trim().toUpperCase() })
      .select("id", "scfId")
      .first());

  const found = new Map<string, LinkedControl | null>();

  for (const ref of new Set(refs)) {
    // oxlint-disable-next-line no-await-in-loop -- a few references, in one transaction.
    const control = await find(ref);

    found.set(ref, control ? { id: control.id, code: control.scfId } : null);
  }

  const missing = [...found].flatMap(([ref, control]) => (control ? [] : [ref]));

  for (const ref of missing) {
    if (!SCF_CONTROL_ID.test(ref.trim().toUpperCase())) {
      throw notFound(`control (${ref}): name a control id, a control's code or an SCF id`);
    }
  }

  if (missing.length > 0) {
    const releaseId = await run(workspaceRelease(tx, workspaceId));

    if (!releaseId) throw invalid("The control catalog is not loaded yet.");

    const scfIds = missing.map((ref) => ref.trim().toUpperCase());

    const known = await tx.orm.public.ScfControl.where({ releaseId })
      .where((row) => row.id.in(scfIds))
      .select("id")
      .all();

    const absent = scfIds.filter((id) => !known.some((row) => row.id === id));

    if (absent.length > 0) throw notFound(`SCF control (${absent.join(", ")}) in the catalog`);

    await copyCatalogControls(tx, deps, { workspaceId, releaseId, scfIds });

    for (const ref of missing) {
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const control = await find(ref);

      found.set(ref, control ? { id: control.id, code: control.scfId } : null);
    }
  }

  return refs.map((ref) => {
    const control = found.get(ref);

    if (!control) throw notFound("control");

    return control;
  });
}

/**
 * Links controls to a live requirement: a new link is custom, with `CUSTOM_LINK_DEFAULTS` unless
 * given; a removed link comes back; a catalog link whose relationship or strength changes is
 * marked edited. Returns the controls it linked. Lock the controls first.
 */
export async function writeLinks(
  ctx: WriteCtx,
  requirementId: string,
  links: readonly { readonly control: LinkedControl; readonly input: LinkInput }[],
) {
  const { tx, caller, now } = ctx;
  const { workspaceId } = caller;

  for (const { control, input } of links) {
    const relationship = relationshipOf(input.relationship);
    const strength = oneToTen(input.strength, "A link's strength");

    // oxlint-disable-next-line no-await-in-loop -- one link after another, in one transaction.
    const existing = await tx.orm.public.RequirementControl.where({
      requirementId,
      controlId: control.id,
    }).first();

    if (!existing) {
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await tx.orm.public.RequirementControl.create({
        workspaceId,
        requirementId,
        controlId: control.id,
        relationship: relationship ?? CUSTOM_LINK_DEFAULTS.relationship,
        strength: strength ?? CUSTOM_LINK_DEFAULTS.strength,
        source: "custom",
      });

      continue;
    }

    const next = {
      relationship: relationship ?? existing.relationship,
      strength: strength ?? existing.strength,
    };

    const edited =
      next.relationship !== existing.relationship || next.strength !== existing.strength;

    if (!edited && existing.removedAt === null) continue;

    // oxlint-disable-next-line no-await-in-loop -- as above.
    await tx.orm.public.RequirementControl.where({ requirementId, controlId: control.id }).update({
      ...next,
      removedAt: null,
      editedAt: edited && existing.source === "catalog" ? now : existing.editedAt,
    });
  }

  return links.map((link) => link.control);
}

export function linkWrites(
  deps: ComplianceDeps,
): Pick<StructureStoreService, "linkControls" | "unlinkControl"> {
  const write = complianceWrite(deps);

  return {
    linkControls: (actor, requirementId, controls) =>
      write(actor, "link controls", async (ctx) => {
        requireManager(ctx.caller, "change a framework's links");

        if (controls.length === 0) throw invalid("Name at least one control to link.");

        const { framework } = await liveRequirementOf(
          ctx.tx,
          ctx.caller.workspaceId,
          requirementId,
        );

        const resolved = await resolveControls(
          ctx,
          deps,
          controls.map((link) => link.control),
        );

        await lockForLinks(
          ctx,
          resolved.map((control) => control.id),
        );

        const linked = await writeLinks(
          ctx,
          requirementId,
          controls.flatMap((input, index) => {
            const control = resolved[index];

            return control ? [{ input, control }] : [];
          }),
        );

        await frameworkChanged(ctx, framework, "links");
        await settle(ctx, {
          frameworkIds: [framework.id],
          controlIds: linked.map((control) => control.id),
        });

        return { controls: linked };
      }),

    unlinkControl: (actor, requirementId, controlId) =>
      write(actor, "unlink control", async (ctx) => {
        requireManager(ctx.caller, "change a framework's links");

        const { framework } = await requirementOf(ctx.tx, ctx.caller.workspaceId, requirementId);

        const link = await ctx.tx.orm.public.RequirementControl.where({
          workspaceId: ctx.caller.workspaceId,
          requirementId,
          controlId,
        }).first();

        if (!link || link.removedAt !== null) throw notFound("link to that control");

        await lockForLinks(ctx, [controlId]);
        await ctx.tx.orm.public.RequirementControl.where({ requirementId, controlId }).update({
          removedAt: ctx.now,
        });

        await frameworkChanged(ctx, framework, "links");
        await settle(ctx, { frameworkIds: [framework.id], controlIds: [controlId] });

        return { unlinked: true as const };
      }),
  };
}
