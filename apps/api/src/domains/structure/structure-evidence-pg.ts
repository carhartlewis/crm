import { customEvidenceCode } from "@comp/core/compliance";
import { ID_PREFIXES } from "@comp/core/ids";
import type { DbTx } from "../../platform/txid.ts";
import {
  invalid,
  notFound,
  optionalText,
  requiredText,
  requireManager,
} from "../compliance/context.ts";
import { type ComplianceDeps, complianceWrite, type WriteCtx } from "../compliance/context-pg.ts";
import { lockEvidence } from "../hub/writers/columns/control-columns-pg.ts";
import { frequencyOf } from "./structure-rules.ts";
import { lockCustomCodes, lockForLinks, settle } from "./structure-shared-pg.ts";
import type { StructureStoreService } from "./structure-store.ts";

/**
 * Evidence items and their links to controls (ADR 0067). A custom item's code is
 * `E-<domain>-C<n>`, where the domain is its first control's. A change to a catalog item marks
 * it edited, so adoption keeps it. Each control a write touches records `control.updated`
 * (`evidence`) and is recomputed in the same transaction.
 */

const itemName = (name: string) => requiredText(name, "An evidence item's name", 300);

/** The controls of the workspace with these ids, in the order given; refuses an unknown one. */
async function controlsOf(tx: DbTx, workspaceId: string, ids: readonly string[]) {
  const unique = [...new Set(ids)];

  const rows =
    unique.length === 0
      ? []
      : await tx.orm.public.Control.where({ workspaceId })
          .where((row) => row.id.in(unique))
          .select("id", "domainCode")
          .all();

  return unique.map((id) => {
    const control = rows.find((row) => row.id === id);

    if (!control) throw notFound(`control (${id})`);

    return control;
  });
}

/** Records `control.updated` (`evidence`) for each control. */
async function evidenceChanged(ctx: WriteCtx, controlIds: readonly string[]) {
  for (const controlId of new Set(controlIds)) {
    // oxlint-disable-next-line no-await-in-loop -- in the same transaction, in order.
    await ctx.event({
      type: "control.updated",
      subjectId: controlId,
      payload: { change: "evidence" },
    });
  }
}

export function evidenceWrites(
  deps: ComplianceDeps,
): Pick<StructureStoreService, "addEvidenceItem" | "updateEvidenceItem" | "unlinkEvidence"> {
  const write = complianceWrite(deps);

  return {
    addEvidenceItem: (actor, input) =>
      write(actor, "add evidence item", async (ctx) => {
        const { tx, caller } = ctx;
        const { workspaceId } = caller;

        requireManager(caller, "add evidence items");

        const controls = await controlsOf(tx, workspaceId, input.control_ids);
        const first = controls[0];

        if (!first) throw invalid("Name at least one control the item proves.");

        const frequency = frequencyOf(input.frequency);

        if (!frequency) throw invalid("Say how often the item is collected.");

        // The code lock comes before the control locks, as in every write that takes both.
        await lockCustomCodes(tx, workspaceId);
        await lockForLinks(
          ctx,
          controls.map((control) => control.id),
        );

        const taken = await tx.orm.public.Evidence.where({ workspaceId }).select("code").all();

        const code = customEvidenceCode(
          first.domainCode,
          taken.map((row) => row.code),
        );

        const id = deps.newId(ID_PREFIXES.evidence);

        await tx.orm.public.Evidence.create({
          id,
          workspaceId,
          source: "custom",
          code,
          name: itemName(input.name),
          description: optionalText(input.description, "The description", 10_000) ?? null,
          frequency,
        });

        for (const control of controls) {
          // oxlint-disable-next-line no-await-in-loop -- a few controls, in one transaction.
          await tx.orm.public.EvidenceControl.create({
            workspaceId,
            evidenceId: id,
            controlId: control.id,
          });
        }

        const controlIds = controls.map((control) => control.id);

        await evidenceChanged(ctx, controlIds);
        await settle(ctx, { controlIds, evidenceIds: [id] });

        return { id, code };
      }),

    updateEvidenceItem: (actor, id, input) =>
      write(actor, "update evidence item", async (ctx) => {
        const { tx, caller, now, run } = ctx;
        const { workspaceId } = caller;

        requireManager(caller, "change evidence items");

        const links = await tx.orm.public.EvidenceControl.where({ workspaceId, evidenceId: id })
          .select("controlId")
          .all();

        const linked = links.map((link) => link.controlId);
        const added = await controlsOf(tx, workspaceId, input.add_control_ids ?? []);
        const fresh = added.filter((control) => !linked.includes(control.id));

        // The recompute locks controls and then this item: take both first, in that order.
        await lockForLinks(ctx, [...linked, ...fresh.map((control) => control.id)]);
        await run(lockEvidence(tx, workspaceId, [id]));

        const item = await tx.orm.public.Evidence.where({ workspaceId, id }).first();

        if (!item) throw notFound("evidence item");

        const next = {
          name: input.name === undefined ? item.name : itemName(input.name),
          description:
            input.description === undefined
              ? item.description
              : (optionalText(input.description, "The description", 10_000) ?? null),
          frequency: frequencyOf(input.frequency) ?? item.frequency,
        };

        const defined =
          next.name !== item.name ||
          next.description !== item.description ||
          next.frequency !== item.frequency;

        if (!defined && fresh.length === 0) return { updated: false };

        if (defined) {
          await tx.orm.public.Evidence.where({ id }).update({
            ...next,
            editedAt: item.source === "catalog" ? now : item.editedAt,
            updatedAt: now,
          });
        }

        for (const control of fresh) {
          // oxlint-disable-next-line no-await-in-loop -- a few controls, in one transaction.
          await tx.orm.public.EvidenceControl.create({
            workspaceId,
            evidenceId: id,
            controlId: control.id,
          });
        }

        const freshIds = fresh.map((control) => control.id);
        const controlIds = defined ? [...linked, ...freshIds] : freshIds;

        await evidenceChanged(ctx, controlIds);
        await settle(ctx, { controlIds, evidenceIds: [id] });

        return { updated: true };
      }),

    unlinkEvidence: (actor, evidenceId, controlId) =>
      write(actor, "unlink evidence", async (ctx) => {
        const { tx, caller, run } = ctx;
        const { workspaceId } = caller;

        requireManager(caller, "change evidence items");

        const link = await tx.orm.public.EvidenceControl.where({
          workspaceId,
          evidenceId,
          controlId,
        }).first();

        if (!link) throw notFound("link between that evidence item and control");

        await lockForLinks(ctx, [controlId]);
        await run(lockEvidence(tx, workspaceId, [evidenceId]));

        // The join row has no mark; adoption links an item and a control only when it creates
        // one of them, so the link stays gone.
        await tx.orm.public.EvidenceControl.where({ workspaceId, evidenceId, controlId }).delete();

        await evidenceChanged(ctx, [controlId]);
        await settle(ctx, { controlIds: [controlId], evidenceIds: [evidenceId] });

        return { unlinked: true as const };
      }),
  };
}
