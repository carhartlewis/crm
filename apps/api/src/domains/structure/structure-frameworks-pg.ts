import { customFrameworkKey } from "@comp/core/compliance";
import { DEDUPE_KEYS } from "@comp/core/events";
import { ID_PREFIXES } from "@comp/core/ids";
import { invalid, optionalText, requireManager } from "../compliance/context.ts";
import { type ComplianceDeps, complianceWrite, type WriteCtx } from "../compliance/context-pg.ts";
import type { RequirementInput } from "./structure.ts";
import { resolveControls, writeLinks } from "./structure-links-pg.ts";
import {
  frameworkName,
  newRequirementCodes,
  parentCodeIn,
  requirementCode,
  requirementFields,
} from "./structure-rules.ts";
import {
  editableFramework,
  frameworkChanged,
  liveCodes,
  lockForLinks,
  settle,
} from "./structure-shared-pg.ts";
import { requirementWrites } from "./structure-requirements-pg.ts";
import type { StructureStoreService } from "./structure-store.ts";

/**
 * Custom frameworks and new requirements (ADR 0067). A custom framework has no release and no
 * focal documents, a key `custom-<slug>` that never changes, and scores by `leaf`. A new
 * requirement on any framework is custom, with a code no live requirement of its framework has.
 */

/** Adds custom requirements, and their links, to an editable framework; returns their ids. */
async function insertRequirements(
  ctx: WriteCtx,
  deps: Pick<ComplianceDeps, "newId">,
  frameworkId: string,
  inputs: readonly RequirementInput[],
) {
  const { tx, caller } = ctx;
  const live = await liveCodes(tx, frameworkId);
  const codes = inputs.map((input) => requirementCode(input.code));
  const added = newRequirementCodes(codes, live);
  const known = new Set([...live, ...added]);

  const last = await tx.orm.public.Requirement.where({ frameworkId })
    .orderBy((row) => row.sort.desc())
    .select("sort")
    .first();

  let sort = (last?.sort ?? -1) + 1;
  const ids: string[] = [];
  const pending: { readonly id: string; readonly input: RequirementInput }[] = [];

  for (const [index, input] of inputs.entries()) {
    const code = codes[index] ?? requirementCode(input.code);
    const fields = requirementFields(input);
    const id = deps.newId(ID_PREFIXES.requirement);

    // oxlint-disable-next-line no-await-in-loop -- in order, so sort follows the input.
    await tx.orm.public.Requirement.create({
      id,
      workspaceId: caller.workspaceId,
      frameworkId,
      source: "custom",
      catalogId: null,
      code,
      name: fields.name ?? null,
      text: fields.text ?? null,
      parentCode: parentCodeIn(fields.parentCode ?? null, code, known),
      sort,
      mapped: false,
      scored: false,
    });

    sort += 1;
    ids.push(id);

    if (input.controls && input.controls.length > 0) pending.push({ id, input });
  }

  const refs = pending.flatMap(({ input }) => (input.controls ?? []).map((link) => link.control));
  const resolved = refs.length === 0 ? [] : await resolveControls(ctx, deps, refs);

  await lockForLinks(
    ctx,
    resolved.map((control) => control.id),
  );

  let next = 0;
  const controlIds: string[] = [];

  for (const { id, input } of pending) {
    const links = (input.controls ?? []).flatMap((link) => {
      const control = resolved[next];

      next += 1;

      return control ? [{ input: link, control }] : [];
    });

    // oxlint-disable-next-line no-await-in-loop -- one requirement after another.
    const linked = await writeLinks(ctx, id, links);

    controlIds.push(...linked.map((control) => control.id));
  }

  return { ids, controlIds };
}

export function frameworkWrites(
  deps: ComplianceDeps,
): Pick<StructureStoreService, "createFramework" | "updateFramework" | "addRequirements"> &
  ReturnType<typeof requirementWrites> {
  const write = complianceWrite(deps);

  return {
    createFramework: (actor, input) =>
      write(actor, "create framework", async (ctx) => {
        const { tx, caller, now } = ctx;
        const { workspaceId } = caller;

        requireManager(caller, "create frameworks");

        const name = frameworkName(input.name);

        // Adoption takes the same lock, so two new frameworks never take one key.
        await tx.execute(
          tx.raw.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`adopt:${workspaceId}`}, 0))`
            .affectedCount()
            .build(),
        );

        const frameworks = await tx.orm.public.Framework.where({ workspaceId })
          .select("key", "sort")
          .all();

        const id = deps.newId(ID_PREFIXES.framework);

        const key = customFrameworkKey(
          name,
          frameworks.map((row) => row.key),
        );

        await tx.orm.public.Framework.create({
          id,
          workspaceId,
          source: "custom",
          releaseId: null,
          key,
          fdis: [],
          name,
          description: optionalText(input.description, "The description", 2000) ?? null,
          scoreUnit: "leaf",
          profiles: [],
          status: "active",
          sort: Math.max(-1, ...frameworks.map((row) => row.sort)) + 1,
          adoptedById: caller.userId,
          adoptedAt: now,
        });

        const { ids, controlIds } = await insertRequirements(
          ctx,
          deps,
          id,
          input.requirements ?? [],
        );

        await ctx.event({
          type: "framework.adopted",
          subjectId: id,
          payload: { key },
          dedupeKey: DEDUPE_KEYS.adopt(id, now),
        });

        await settle(ctx, { frameworkIds: [id], controlIds });

        return { id, key, requirement_ids: ids };
      }),

    updateFramework: (actor, id, input) =>
      write(actor, "update framework", async (ctx) => {
        const { tx, caller } = ctx;

        requireManager(caller, "change frameworks");

        const framework = await editableFramework(tx, caller.workspaceId, id);
        const name = input.name === undefined ? framework.name : frameworkName(input.name);

        const description =
          input.description === undefined
            ? framework.description
            : (optionalText(input.description, "The description", 2000) ?? null);

        if (name === framework.name && description === framework.description) {
          return { updated: false };
        }

        await tx.orm.public.Framework.where({ id }).update({ name, description });
        await frameworkChanged(ctx, framework, "details");

        return { updated: true };
      }),

    addRequirements: (actor, frameworkId, requirements) =>
      write(actor, "add requirements", async (ctx) => {
        requireManager(ctx.caller, "change a framework's requirements");

        if (requirements.length === 0) throw invalid("Give at least one requirement to add.");

        const framework = await editableFramework(ctx.tx, ctx.caller.workspaceId, frameworkId);
        const { ids, controlIds } = await insertRequirements(ctx, deps, frameworkId, requirements);

        await frameworkChanged(ctx, framework, "requirements");

        await settle(ctx, { frameworkIds: [frameworkId], controlIds });

        return { ids };
      }),

    ...requirementWrites(deps),
  };
}
