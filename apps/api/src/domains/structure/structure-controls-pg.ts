import { CUSTOM_CONTROL_WEIGHT, CUSTOM_DOMAIN, nextCustomControlCode } from "@comp/core/compliance";
import { ID_PREFIXES } from "@comp/core/ids";
import type { DbTx } from "../../platform/txid.ts";
import {
  invalid,
  notFound,
  optionalText,
  requiredText,
  requireManager,
} from "../compliance/context.ts";
import { type ComplianceDeps, complianceWrite } from "../compliance/context-pg.ts";
import { renameControlCode } from "../hub/writers/columns/code-columns-pg.ts";
import { cadenceOf, customControlCode, domainCode, oneToTen } from "./structure-rules.ts";
import { lockCustomCodes, settle } from "./structure-shared-pg.ts";
import type { StructureStoreService } from "./structure-store.ts";

/**
 * Custom controls and control definitions (ADR 0067). A custom control's code lives in
 * `control.scf_id`, never has the shape of an SCF id, and is no SCF id in any release, so a later
 * catalog release cannot take it. A change to a catalog control marks it edited, so adoption
 * keeps it; a catalog control keeps its SCF id.
 */

/** Refuses a custom code the workspace holds or a release has as an SCF id. */
async function requireFreeCode(tx: DbTx, workspaceId: string, code: string) {
  if (await tx.orm.public.Control.where({ workspaceId, scfId: code }).select("id").first()) {
    throw invalid(`This workspace has a control with the code ${code}.`);
  }

  if (await tx.orm.public.ScfControl.where({ id: code }).select("id").first()) {
    throw invalid(`${code} is an SCF control id; a custom control needs its own code.`);
  }

  return code;
}

/** Refuses a domain that is neither `CUSTOM` nor an SCF domain of any release. */
async function requireDomain(tx: DbTx, code: string) {
  if (code === CUSTOM_DOMAIN) return code;

  if (!(await tx.orm.public.ScfDomain.where({ code }).select("code").first())) {
    throw invalid(`${code} is not an SCF domain. Name one such as IAC, or none for CUSTOM.`);
  }

  return code;
}

const controlName = (name: string) => requiredText(name, "A control's name", 300);

const controlDescription = (text: string) => requiredText(text, "A control's description", 10_000);

export function controlWrites(
  deps: ComplianceDeps,
): Pick<StructureStoreService, "createControl" | "updateControlDefinition"> {
  const write = complianceWrite(deps);

  return {
    createControl: (actor, input) =>
      write(actor, "create control", async (ctx) => {
        const { tx, caller } = ctx;
        const { workspaceId } = caller;

        requireManager(caller, "create controls");

        await lockCustomCodes(tx, workspaceId);

        const code =
          input.code === undefined
            ? nextCustomControlCode(
                (await tx.orm.public.Control.where({ workspaceId }).select("scfId").all()).map(
                  (row) => row.scfId,
                ),
              )
            : await requireFreeCode(tx, workspaceId, customControlCode(input.code));

        const id = deps.newId(ID_PREFIXES.control);

        await tx.orm.public.Control.create({
          id,
          workspaceId,
          source: "custom",
          releaseId: null,
          scfId: code,
          domainCode: await requireDomain(tx, domainCode(input.domain)),
          name: controlName(input.name),
          description: controlDescription(input.description),
          question: optionalText(input.question, "A control's question", 2000) ?? null,
          weight: oneToTen(input.weight, "A control's weight") ?? CUSTOM_CONTROL_WEIGHT,
          cadence: cadenceOf(input.cadence) ?? null,
        });

        await ctx.event({
          type: "control.updated",
          subjectId: id,
          payload: { change: "definition" },
        });

        await settle(ctx, { controlIds: [id] });

        return { id, code };
      }),

    updateControlDefinition: (actor, id, input) =>
      write(actor, "update control definition", async (ctx) => {
        const { tx, caller, now, run } = ctx;
        const { workspaceId } = caller;

        requireManager(caller, "change a control's definition");

        const control = await tx.orm.public.Control.where({ workspaceId, id }).first();

        if (!control) throw notFound("control");

        const renamed =
          input.code !== undefined && input.code.trim().toUpperCase() !== control.scfId;

        if (renamed && control.source === "custom") await lockCustomCodes(tx, workspaceId);

        const code =
          input.code === undefined || !renamed
            ? control.scfId
            : control.source === "custom"
              ? await requireFreeCode(tx, workspaceId, customControlCode(input.code))
              : null;

        if (code === null) throw invalid("A catalog control keeps its SCF id as its code.");

        const next = {
          name: input.name === undefined ? control.name : controlName(input.name),
          description:
            input.description === undefined
              ? control.description
              : controlDescription(input.description),
          question:
            input.question === undefined
              ? control.question
              : (optionalText(input.question, "A control's question", 2000) ?? null),
          weight: oneToTen(input.weight, "A control's weight") ?? control.weight,
          cadence: input.cadence === undefined ? control.cadence : cadenceOf(input.cadence),
        };

        const defined =
          next.name !== control.name ||
          next.description !== control.description ||
          next.question !== control.question ||
          next.weight !== control.weight ||
          next.cadence !== control.cadence;

        if (!defined && code === control.scfId) return { updated: false };

        await tx.orm.public.Control.where({ id }).update({
          ...next,
          scfId: code,
          editedAt: defined && control.source === "catalog" ? now : control.editedAt,
          updatedAt: now,
        });

        // Signals and source links key on the code, so they follow it.
        if (code !== control.scfId) {
          await run(renameControlCode(tx, workspaceId, control.scfId, code));
        }

        await ctx.event({
          type: "control.updated",
          subjectId: id,
          payload: { change: "definition" },
        });

        await settle(ctx, { controlIds: [id] });

        return { updated: true };
      }),
  };
}
