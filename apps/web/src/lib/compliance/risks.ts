import {
  RISK_ACCEPTANCES_SYNC_PATH,
  RISK_CONTROLS_SYNC_PATH,
  RISKS_SYNC_PATH,
} from "@comp/core/api";
import {
  ACCEPTANCE_MAX_DAYS,
  acceptanceDayProblem,
  acceptanceExpiresAt,
} from "@comp/core/compliance";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { mutationOptions } from "@tanstack/react-query";
import { readOnly, readOnlyBy } from "../read-only-collection.ts";
import { syncedRecords } from "../synced-records.ts";
import type { Risk, RiskAcceptance, RiskControl } from "./rows.ts";
import { archivedFlag, patchOf, writeAndAwait } from "./write.ts";

const EDITABLE = [
  "title",
  "description",
  "category",
  "scf_risk_id",
  "owner_user_id",
  "treatment",
  "treatment_note",
  "status",
  "review_due_at",
  "inherent_likelihood",
  "inherent_impact",
  "residual_likelihood",
  "residual_impact",
] as const;

export const risksCollection = syncedRecords<Risk>({
  name: "risks",
  syncPath: RISKS_SYNC_PATH,
  writePath: "/api/risks",
  createBody: (row) => ({
    id: row.id,
    title: row.title,
    description: row.description,
    category: row.category,
    scf_risk_id: row.scf_risk_id,
    owner_user_id: row.owner_user_id,
    treatment: row.treatment,
    inherent_likelihood: row.inherent_likelihood,
    inherent_impact: row.inherent_impact,
  }),
  patchBody: (changes) => ({ ...patchOf(changes, EDITABLE), ...archivedFlag(changes) }),
});

export type RisksCollection = ReturnType<typeof risksCollection>;

export const riskControlsCollection = readOnlyBy<RiskControl>(
  "risk-controls",
  RISK_CONTROLS_SYNC_PATH,
  (row) => `${row.risk_id}:${row.control_id}`,
);

export const riskAcceptancesCollection = readOnly<RiskAcceptance>(
  "risk-acceptances",
  RISK_ACCEPTANCES_SYNC_PATH,
);

/** Likelihood times impact, 1 to 25; null until both are set. */
export function riskScore(likelihood: number | null, impact: number | null) {
  return likelihood === null || impact === null ? null : likelihood * impact;
}

/** The acceptance in force on a risk: not revoked and not expired, latest expiry first. */
export function activeAcceptance(
  acceptances: readonly RiskAcceptance[],
  riskId: string,
  now: Date,
) {
  return acceptances
    .filter(
      (acceptance) =>
        acceptance.risk_id === riskId &&
        acceptance.revoked_at === null &&
        new Date(acceptance.expires_at) > now,
    )
    .toSorted((left, right) => right.expires_at.localeCompare(left.expires_at))[0];
}

/**
 * An acceptance form's expiry day, checked by the API's own rule (spec 4.8): after today, and no
 * later than the API takes.
 */
export function acceptanceDayError(day: string, now: Date) {
  if (!day) return "Pick when it expires";

  switch (acceptanceDayProblem(day, now)) {
    case "past":
      return "Pick a day after today";
    case "too_late":
      return `An acceptance lasts at most ${ACCEPTANCE_MAX_DAYS} days`;
    case null:
      return undefined;
  }
}

/** The expiry sent for a chosen day, as the API's rule allows it at the moment of sending. */
export const acceptanceExpiry = (day: string) => acceptanceExpiresAt(day, new Date()).toISOString();

export interface RiskInput {
  readonly title: string;
  readonly description: string | null;
  readonly scf_risk_id: string | null;
  readonly owner_user_id: string | null;
  readonly inherent_likelihood: number | null;
  readonly inherent_impact: number | null;
}

export function newRisk(workspaceId: string, input: RiskInput): Risk {
  const now = new Date().toISOString();

  return {
    id: createId(ID_PREFIXES.risk),
    workspace_id: workspaceId,
    title: input.title,
    description: input.description,
    scf_risk_id: input.scf_risk_id,
    category: null,
    source_kind: "member",
    source_id: null,
    owner_user_id: input.owner_user_id,
    inherent_likelihood: input.inherent_likelihood,
    inherent_impact: input.inherent_impact,
    residual_likelihood: null,
    residual_impact: null,
    treatment: "undecided",
    treatment_note: null,
    status: "open",
    review_due_at: null,
    archived_at: null,
    created_at: now,
    updated_at: now,
  };
}

/** Creates a risk, then links its controls once it exists. */
export const createRiskMutation = mutationOptions({
  mutationKey: ["risks", "create"],
  mutationFn: async (args: {
    collection: RisksCollection;
    workspaceId: string;
    input: RiskInput;
    controlIds: readonly string[];
  }) => {
    const row = newRisk(args.workspaceId, args.input);

    await args.collection.insert(row).when("settled");

    if (args.controlIds.length > 0) {
      await setRiskControls(args.workspaceId, row.id, args.controlIds);
    }

    return row.id;
  },
});

/** Replaces a risk's member control links; hub links stay. */
export function setRiskControls(
  workspaceId: string,
  riskId: string,
  controlIds: readonly string[],
) {
  return writeAndAwait(
    riskControlsCollection(workspaceId),
    `/api/risks/${encodeURIComponent(riskId)}`,
    "PATCH",
    { control_ids: controlIds },
  );
}

export const riskControlsMutation = mutationOptions({
  mutationKey: ["risks", "controls"],
  mutationFn: (args: { workspaceId: string; riskId: string; controlIds: readonly string[] }) =>
    setRiskControls(args.workspaceId, args.riskId, args.controlIds),
});

export interface AcceptanceInput {
  readonly note: string | null;
  readonly residual_likelihood: number;
  readonly residual_impact: number;
  /** A calendar day; the acceptance ends at its close. */
  readonly expires_on: string;
}

/** Accepts a risk until a date, at most 365 days away (owners and admins). */
export const acceptRiskMutation = mutationOptions({
  mutationKey: ["risks", "accept"],
  mutationFn: (args: { workspaceId: string; riskId: string; input: AcceptanceInput }) =>
    writeAndAwait(
      riskAcceptancesCollection(args.workspaceId),
      `/api/risks/${encodeURIComponent(args.riskId)}/acceptances`,
      "POST",
      {
        id: createId(ID_PREFIXES.risk_acceptance),
        note: args.input.note,
        residual_likelihood: args.input.residual_likelihood,
        residual_impact: args.input.residual_impact,
        expires_at: acceptanceExpiry(args.input.expires_on),
      },
    ),
});

export const revokeAcceptanceMutation = mutationOptions({
  mutationKey: ["risks", "revoke-acceptance"],
  mutationFn: (args: { workspaceId: string; id: string }) =>
    writeAndAwait(
      riskAcceptancesCollection(args.workspaceId),
      `/api/risk-acceptances/${encodeURIComponent(args.id)}/revoke`,
      "POST",
    ),
});
