import { type ControlStatus } from "@comp/core/compliance";
import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "./compliance/ComplianceKit.ts";
import {
  type ComplianceDeps,
  type ComplianceError,
  complianceRead,
  complianceWrite,
  invalid,
  notFound,
  optionalText,
  requireMember,
  txidOf,
} from "./compliance/context.ts";
import type { Actor } from "./record-writes.ts";

/**
 * Controls and requirements (spec 11, 12): any member changes a control's status, owner and
 * notes; the hub owns every other column. Each change records `control.updated`, and
 * `control-state` recomputes the control from there.
 */

export interface ControlDetail {
  readonly id: string;
  readonly scf_id: string;
  readonly description: string;
  readonly question: string | null;
  readonly objectives: readonly { readonly id: string; readonly text: string }[];
}

export interface RequirementDetail {
  readonly id: string;
  readonly code: string;
  readonly name: string | null;
  readonly text: string | null;
}

export interface ControlChange {
  readonly status?: ControlStatus | undefined;
  readonly not_applicable_reason?: string | null | undefined;
  readonly owner_user_id?: string | null | undefined;
  readonly notes?: string | null | undefined;
}

export interface ControlsService {
  readonly getControl: (actor: Actor, id: string) => Effect.Effect<ControlDetail, ComplianceError>;
  readonly updateControl: (
    actor: Actor,
    id: string,
    input: ControlChange,
  ) => Effect.Effect<{ readonly txid: number }, ComplianceError>;
  readonly getRequirement: (
    actor: Actor,
    id: string,
  ) => Effect.Effect<RequirementDetail, ComplianceError>;
}

export function makeControls(deps: ComplianceDeps): ControlsService {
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

        const objectives = await tx.orm.public.ScfAssessmentObjective.where({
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
      write(actor, "update control", async ({ tx, caller, event }) => {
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
          updatedAt: new Date(),
        });

        for (const change of changes) {
          // oxlint-disable-next-line no-await-in-loop -- in the same transaction, in order.
          await event({ type: "control.updated", subjectId: id, payload: { change } });
        }
      }).pipe(Effect.map(txidOf)),
  };
}

export class Controls extends Context.Service<Controls, ControlsService>()(
  "@comp/api/services/Controls",
) {
  static readonly layer = Layer.effect(
    Controls,
    Effect.gen(function* () {
      return makeControls(yield* ComplianceKit);
    }),
  ).pipe(Layer.provide(ComplianceKit.layer));
}
