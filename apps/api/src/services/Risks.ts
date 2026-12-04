import {
  ACCEPTANCE_MAX_DAYS,
  acceptanceExpiryProblem,
  type RiskStatus,
  type RiskTreatment,
} from "@comp/core/compliance";
import { DEDUPE_KEYS } from "@comp/core/events";
import { ID_PREFIXES } from "@comp/core/ids";
import { RISK_FIELDS } from "@comp/core/records";
import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "./compliance/ComplianceKit.ts";
import {
  type ComplianceDeps,
  type ComplianceError,
  complianceWrite,
  fieldValue,
  invalid,
  notFound,
  optionalText,
  parseTime,
  requiredValue,
  requireId,
  requireManager,
  requireMember,
  txidOf,
} from "./compliance/context.ts";
import type { Actor } from "./record-writes.ts";
import type { DbTx } from "./txid.ts";

/**
 * Risks and risk acceptances (spec 4.8, 9.9, 12). Any member adds and edits risks, including the
 * owner, treatment and review date of hub risks; owners and admins archive, accept and revoke.
 * An acceptance expires within 365 days, and a revoke takes effect at once: it records
 * `risk_acceptance.expired` with the clock's key, so the clock adds nothing later.
 */

export interface RiskScores {
  readonly inherent_likelihood?: number | null | undefined;
  readonly inherent_impact?: number | null | undefined;
  readonly residual_likelihood?: number | null | undefined;
  readonly residual_impact?: number | null | undefined;
}

export interface CreateRiskInput extends RiskScores {
  readonly id: string;
  readonly title: string;
  readonly description?: string | null | undefined;
  readonly category?: string | null | undefined;
  readonly scf_risk_id?: string | null | undefined;
  readonly owner_user_id?: string | null | undefined;
  readonly treatment?: RiskTreatment | undefined;
  readonly treatment_note?: string | null | undefined;
  readonly review_due_at?: string | null | undefined;
  readonly control_ids?: readonly string[] | undefined;
}

export interface UpdateRiskInput extends RiskScores {
  readonly title?: string | undefined;
  readonly description?: string | null | undefined;
  readonly category?: string | null | undefined;
  readonly scf_risk_id?: string | null | undefined;
  readonly owner_user_id?: string | null | undefined;
  readonly treatment?: RiskTreatment | undefined;
  readonly treatment_note?: string | null | undefined;
  readonly status?: RiskStatus | undefined;
  readonly review_due_at?: string | null | undefined;
  readonly control_ids?: readonly string[] | undefined;
  readonly archived?: boolean | undefined;
}

export interface AcceptRiskInput {
  readonly id: string;
  readonly note?: string | null | undefined;
  readonly residual_likelihood: number;
  readonly residual_impact: number;
  readonly expires_at: string;
}

type Written = Effect.Effect<{ readonly txid: number }, ComplianceError>;

export interface RisksService {
  readonly create: (actor: Actor, input: CreateRiskInput) => Written;
  readonly update: (actor: Actor, id: string, input: UpdateRiskInput) => Written;
  readonly accept: (actor: Actor, riskId: string, input: AcceptRiskInput) => Written;
  readonly revokeAcceptance: (actor: Actor, id: string) => Written;
}

const level = (value: number | null | undefined, field: string) => {
  if (value === undefined || value === null) return value;

  if (!Number.isInteger(value) || value < 1 || value > 5) throw invalid(`${field} is 1 to 5.`);

  return value;
};

/** Replaces a risk's member links with `controlIds`; hub and catalog links stay. */
async function setMemberControls(
  tx: DbTx,
  workspaceId: string,
  riskId: string,
  controlIds: readonly string[],
) {
  const wanted = [...new Set(controlIds)];

  for (const controlId of wanted) {
    // oxlint-disable-next-line no-await-in-loop -- a few controls, each checked in turn.
    if (!(await tx.orm.public.Control.where({ workspaceId, id: controlId }).first())) {
      throw notFound("control");
    }
  }

  const current = await tx.orm.public.RiskControl.where({ workspaceId, riskId }).all();

  for (const link of current) {
    if (link.source === "member" && !wanted.includes(link.controlId)) {
      // oxlint-disable-next-line no-await-in-loop -- a few links, in order.
      await tx.orm.public.RiskControl.where({ riskId, controlId: link.controlId }).delete();
    }
  }

  for (const controlId of wanted) {
    if (current.some((link) => link.controlId === controlId)) continue;

    // oxlint-disable-next-line no-await-in-loop -- a few links, in order.
    await tx.orm.public.RiskControl.create({ workspaceId, riskId, controlId, source: "member" });
  }
}

const sourceKindOf = (value: string) =>
  value === "vendor_finding" ||
  value === "pentest_finding" ||
  value === "vendor_document" ||
  value === "framework" ||
  value === "control_gap"
    ? value
    : "member";

export function makeRisks(deps: ComplianceDeps): RisksService {
  const write = complianceWrite(deps);

  return {
    create: (actor, input) =>
      write(actor, "add risk", async ({ tx, caller, event }) => {
        const { workspaceId } = caller;
        const id = requireId(ID_PREFIXES.risk, input.id, "risk");
        const known = await tx.orm.public.Risk.where({ id }).first();

        if (known) {
          if (known.workspaceId !== workspaceId) throw invalid("That risk id is taken.");

          return;
        }

        await tx.orm.public.Risk.create({
          id,
          workspaceId,
          title: requiredValue(RISK_FIELDS.title, input.title),
          description: fieldValue(RISK_FIELDS.description, input.description) ?? null,
          category: fieldValue(RISK_FIELDS.category, input.category) ?? null,
          scfRiskId: fieldValue(RISK_FIELDS.scf_risk_id, input.scf_risk_id) ?? null,
          sourceKind: "member",
          ownerUserId: await requireMember(tx, workspaceId, input.owner_user_id ?? caller.userId),
          inherentLikelihood: level(input.inherent_likelihood, "The inherent likelihood") ?? null,
          inherentImpact: level(input.inherent_impact, "The inherent impact") ?? null,
          residualLikelihood: level(input.residual_likelihood, "The residual likelihood") ?? null,
          residualImpact: level(input.residual_impact, "The residual impact") ?? null,
          treatment: input.treatment ?? "undecided",
          treatmentNote: fieldValue(RISK_FIELDS.treatment_note, input.treatment_note) ?? null,
          status: "open",
          reviewDueAt: parseTime(input.review_due_at, "The review date") ?? null,
        });

        await setMemberControls(tx, workspaceId, id, input.control_ids ?? []);

        await event({ type: "risk.created", subjectId: id, payload: { sourceKind: "member" } });
      }).pipe(Effect.map(txidOf)),

    update: (actor, id, input) =>
      write(actor, "update risk", async ({ tx, caller, now, event }) => {
        const { workspaceId } = caller;
        const risk = await tx.orm.public.Risk.where({ workspaceId, id }).first();

        if (!risk) throw notFound("risk");

        if (input.archived !== undefined) requireManager(caller, "archive risks");

        const status: string = input.archived === true ? "closed" : (input.status ?? risk.status);

        await tx.orm.public.Risk.where({ id }).update({
          title:
            input.title === undefined ? risk.title : requiredValue(RISK_FIELDS.title, input.title),
          description:
            input.description === undefined
              ? risk.description
              : (fieldValue(RISK_FIELDS.description, input.description) ?? null),
          category:
            input.category === undefined
              ? risk.category
              : (fieldValue(RISK_FIELDS.category, input.category) ?? null),
          scfRiskId:
            input.scf_risk_id === undefined
              ? risk.scfRiskId
              : (fieldValue(RISK_FIELDS.scf_risk_id, input.scf_risk_id) ?? null),
          ownerUserId:
            input.owner_user_id === undefined
              ? risk.ownerUserId
              : await requireMember(tx, workspaceId, input.owner_user_id),
          inherentLikelihood:
            input.inherent_likelihood === undefined
              ? risk.inherentLikelihood
              : (level(input.inherent_likelihood, "The inherent likelihood") ?? null),
          inherentImpact:
            input.inherent_impact === undefined
              ? risk.inherentImpact
              : (level(input.inherent_impact, "The inherent impact") ?? null),
          residualLikelihood:
            input.residual_likelihood === undefined
              ? risk.residualLikelihood
              : (level(input.residual_likelihood, "The residual likelihood") ?? null),
          residualImpact:
            input.residual_impact === undefined
              ? risk.residualImpact
              : (level(input.residual_impact, "The residual impact") ?? null),
          treatment: input.treatment ?? risk.treatment,
          treatmentNote:
            input.treatment_note === undefined
              ? risk.treatmentNote
              : (fieldValue(RISK_FIELDS.treatment_note, input.treatment_note) ?? null),
          status,
          reviewDueAt:
            input.review_due_at === undefined
              ? risk.reviewDueAt
              : (parseTime(input.review_due_at, "The review date") ?? null),
          archivedAt:
            input.archived === undefined
              ? risk.archivedAt
              : input.archived
                ? (risk.archivedAt ?? now)
                : null,
          updatedAt: now,
        });

        if (input.control_ids !== undefined) {
          await setMemberControls(tx, workspaceId, id, input.control_ids);
        }

        const sourceKind = sourceKindOf(risk.sourceKind);
        const closing = status === "closed" && risk.status !== "closed";

        await event({
          type: closing ? "risk.closed" : "risk.updated",
          subjectId: id,
          payload: { sourceKind },
        });
      }).pipe(Effect.map(txidOf)),

    accept: (actor, riskId, input) =>
      write(actor, "accept risk", async ({ tx, caller, now, event }) => {
        requireManager(caller, "accept risks");

        const { workspaceId } = caller;
        const id = requireId(ID_PREFIXES.risk_acceptance, input.id, "acceptance");
        const known = await tx.orm.public.RiskAcceptance.where({ id }).first();

        if (known) {
          if (known.workspaceId !== workspaceId || known.riskId !== riskId) {
            throw invalid("That acceptance id is taken.");
          }

          return;
        }

        const risk = await tx.orm.public.Risk.where({ workspaceId, id: riskId }).first();

        if (!risk) throw notFound("risk");

        if (risk.status !== "open") throw invalid("Only an open risk can be accepted.");

        const expiresAt = parseTime(input.expires_at, "The expiry");

        if (!expiresAt) throw invalid("An acceptance needs an expiry after today.");

        const problem = acceptanceExpiryProblem(expiresAt, now);

        if (problem === "past") throw invalid("An acceptance needs an expiry after today.");

        if (problem === "too_late")
          throw invalid(`An acceptance expires within ${ACCEPTANCE_MAX_DAYS} days.`);

        const residualLikelihood = level(input.residual_likelihood, "The residual likelihood") ?? 1;
        const residualImpact = level(input.residual_impact, "The residual impact") ?? 1;

        await tx.orm.public.RiskAcceptance.create({
          id,
          workspaceId,
          riskId,
          acceptedById: caller.userId,
          note: optionalText(input.note, "The note", 4000) ?? null,
          residualLikelihood,
          residualImpact,
          expiresAt,
        });

        await tx.orm.public.Risk.where({ id: riskId }).update({
          treatment: "accept",
          residualLikelihood,
          residualImpact,
          updatedAt: now,
        });

        await event({ type: "risk.accepted", subjectId: id, payload: { riskId } });
      }).pipe(Effect.map(txidOf)),

    revokeAcceptance: (actor, id) =>
      write(actor, "revoke acceptance", async ({ tx, caller, now, event }) => {
        requireManager(caller, "revoke risk acceptances");

        const acceptance = await tx.orm.public.RiskAcceptance.where({
          workspaceId: caller.workspaceId,
          id,
        }).first();

        if (!acceptance) throw notFound("acceptance");

        if (acceptance.revokedAt !== null) return;

        await tx.orm.public.RiskAcceptance.where({ id }).update({
          revokedAt: now,
          revokedById: caller.userId,
        });

        await event({
          type: "risk_acceptance.expired",
          subjectId: id,
          payload: { riskId: acceptance.riskId },
          dedupeKey: DEDUPE_KEYS.acceptance(id, "expired", acceptance.expiresAt),
        });
      }).pipe(Effect.map(txidOf)),
  };
}

export class Risks extends Context.Service<Risks, RisksService>()("@comp/api/services/Risks") {
  static readonly layer = Layer.effect(
    Risks,
    Effect.gen(function* () {
      return makeRisks(yield* ComplianceKit);
    }),
  ).pipe(Layer.provide(ComplianceKit.layer));
}
