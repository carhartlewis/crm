import { invalid, notFound, optionalText } from "../compliance/context.ts";
import {
  type ComplianceDeps,
  complianceRead,
  complianceWrite,
  requireMember,
} from "../compliance/context-pg.ts";
import type { ControlsStoreService } from "./controls-store.ts";

/** The Postgres adapter of `ControlsStore`: each call is one compliance transaction. */
export function pgControlsStore(deps: ComplianceDeps): ControlsStoreService {
  const write = complianceWrite(deps);
  const read = complianceRead(deps);

  return {
    getControl: (actor, id) =>
      read(actor, "read control", async ({ tx, caller }) => {
        const control = await tx.orm.public.Control.where({
          workspaceId: caller.workspaceId,
          id,
        }).first();

        if (!control) throw notFound("control");

        // A custom control has no release and no SCF objectives (ADR 0067).
        const objectives =
          control.releaseId === null
            ? []
            : await tx.orm.public.ScfAssessmentObjective.where({
                releaseId: control.releaseId,
                controlId: control.scfId,
              })
                .select("id", "text")
                .orderBy((row) => row.id.asc())
                .all();

        return {
          id: control.id,
          scf_id: control.scfId,
          description: control.description,
          question: control.question,
          objectives,
        };
      }),

    getRequirement: (actor, id) =>
      read(actor, "read requirement", async ({ tx, caller }) => {
        const requirement = await tx.orm.public.Requirement.where({
          workspaceId: caller.workspaceId,
          id,
        }).first();

        if (!requirement) throw notFound("requirement");

        return {
          id: requirement.id,
          code: requirement.code,
          name: requirement.name,
          text: requirement.text,
        };
      }),

    updateControl: (actor, id, input) =>
      write(actor, "update control", async ({ tx, caller, now, event }) => {
        const { workspaceId } = caller;
        const control = await tx.orm.public.Control.where({ workspaceId, id }).first();

        if (!control) throw notFound("control");

        const status = input.status ?? control.status;

        const reason =
          status === "not_applicable"
            ? (optionalText(input.not_applicable_reason, "The reason", 2000) ??
              (input.not_applicable_reason === undefined ? control.notApplicableReason : null))
            : null;

        if (status === "not_applicable" && !reason) {
          throw invalid("Say why this control does not apply.");
        }

        const owner =
          input.owner_user_id === undefined
            ? control.ownerUserId
            : await requireMember(tx, workspaceId, input.owner_user_id);

        const notes =
          input.notes === undefined ? control.notes : optionalText(input.notes, "Notes", 10_000);

        const changes: ("status" | "owner" | "notes")[] = [];

        if (status !== control.status || reason !== control.notApplicableReason) {
          changes.push("status");
        }

        if (owner !== control.ownerUserId) changes.push("owner");

        if ((notes ?? null) !== control.notes) changes.push("notes");

        if (changes.length === 0) return;

        await tx.orm.public.Control.where({ id }).update({
          status,
          notApplicableReason: reason,
          ownerUserId: owner,
          notes: notes ?? null,
          updatedAt: now,
        });

        for (const change of changes) {
          // oxlint-disable-next-line no-await-in-loop -- in the same transaction, in order.
          await event({ type: "control.updated", subjectId: id, payload: { change } });
        }
      }),
  };
}
