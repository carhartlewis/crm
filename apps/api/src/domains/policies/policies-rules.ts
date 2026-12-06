import { addMonths } from "@comp/compliance/state";
import type { PolicyFacts, ReviewFrequency } from "@comp/core/compliance";
import type { POLICY_CHANGES } from "@comp/core/events";
import { type Caller, forbidden, invalid, isManager } from "../compliance/context.ts";
import type { DraftVersionInput } from "./policies.ts";

/** The pure rules of policies (spec 4.6, 9.4): who decides, review dates, a draft's facts. */

const REVIEW_MONTHS: Readonly<Record<ReviewFrequency, number>> = {
  quarterly: 3,
  semi_annual: 6,
  yearly: 12,
};

const reviewFrequency = (value: string): ReviewFrequency =>
  value === "quarterly" || value === "semi_annual" ? value : "yearly";

/** The next review of a policy published at `now`, by its stored review frequency. */
export const nextReviewAt = (now: Date, frequency: string) =>
  addMonths(now, REVIEW_MONTHS[reviewFrequency(frequency)]);

/** The approver, owners and admins decide a policy's drafts. */
export function requireDecider(caller: Caller, approverUserId: string | null) {
  if (caller.userId !== approverUserId && !isManager(caller.role)) {
    throw forbidden("Only the policy's approver, owners and admins can publish or decline it.");
  }
}

/** A policy change that its signals read, recomputed here as a `SignalWriter` library call. */
export type PolicyChange = (typeof POLICY_CHANGES)[number];

/**
 * The facts a new version stores: the draft's own, else the policy's current ones. A drift draft
 * must give the new value of the fact it fixes.
 */
export function draftFacts(current: PolicyFacts, input: DraftVersionInput): PolicyFacts {
  if (input.drift_fact !== undefined && input.facts?.[input.drift_fact] === undefined) {
    throw invalid(`A drift draft gives the new ${input.drift_fact} in its facts.`);
  }

  return input.facts ?? current;
}
