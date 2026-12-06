import type { PolicyStatus } from "@comp/core/compliance";
import { TASK_RULES } from "../tasks.ts";
import {
  iso,
  mediumFail,
  type SignalAdapter,
  type SignalDraft,
  summary,
  voidDraft,
} from "./types.ts";

/**
 * The `policy` adapter (spec 9.8): one source per policy. Its controls come from `policy_control`
 * (`links.by = "source"`), so a policy with no linked control has no signals.
 */

export interface PolicyState {
  readonly policy: {
    readonly id: string;
    readonly name: string;
    readonly status: PolicyStatus;
    readonly nextReviewAt: Date | null;
  };
  /** The published version, or null when there is none. */
  readonly published: {
    readonly versionId: string;
    readonly revision: number;
    readonly approvedById: string | null;
    readonly publishedAt: Date;
  } | null;
  /** The SCF controls of its `policy_control` rows, with the ERL item each one proves. */
  readonly controls: readonly {
    readonly scfControlId: string;
    readonly evidenceCode: string | null;
  }[];
}

/** The outcome for each linked control, the first row of 9.8 that matches. */
export function policySignals(state: PolicyState, now: Date): readonly SignalDraft[] {
  const { policy, published } = state;

  if (policy.status === "archived") {
    return state.controls.map((link) => voidDraft(link.scfControlId, "archived"));
  }

  if (!published) {
    return state.controls.map((link) => mediumFail(link.scfControlId, "unpublished"));
  }

  if (policy.nextReviewAt !== null && policy.nextReviewAt <= now) {
    return state.controls.map((link) =>
      mediumFail(link.scfControlId, `review_due:${iso(policy.nextReviewAt)}`),
    );
  }

  const sourceVersion = `published:${published.versionId}:${iso(policy.nextReviewAt)}`;

  return state.controls.map(
    (link): SignalDraft => ({
      scfControlId: link.scfControlId,
      outcome: "pass",
      severity: null,
      fixBy: null,
      riskAcceptanceId: null,
      // Empty: the proof goes to the control's ATT item, if it has one (8.4).
      evidenceCodes: link.evidenceCode ? [link.evidenceCode] : [],
      proof: {
        summary: summary(`${policy.name}, revision ${published.revision}, is published.`),
        details: {
          policyId: policy.id,
          versionId: published.versionId,
          revision: published.revision,
          approvedById: published.approvedById,
          publishedAt: published.publishedAt.toISOString(),
        },
        validUntil: policy.nextReviewAt,
      },
      sourceVersion,
    }),
  );
}

export const policyAdapter: SignalAdapter<"policy", PolicyState> = {
  kind: "policy",
  events: [
    "policy.created",
    "policy.published",
    "policy.unpublished",
    "policy.archived",
    "policy.review_due",
  ],
  sourcesOf: (event) => [event.subjectId],
  links: { by: "source" },
  signals: policySignals,
  tasks: [TASK_RULES.policy_review, TASK_RULES.policy_drift],
  clock: [
    {
      table: "policy",
      column: "next_review_at",
      event: "policy.review_due",
      offsetsDays: [-14, 0],
    },
  ],
};
