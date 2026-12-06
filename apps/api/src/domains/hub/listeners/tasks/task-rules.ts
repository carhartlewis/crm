import { evidenceState, isCountingCheck } from "@comp/compliance/state";
import {
  acceptanceExpiryRef,
  planAcceptanceExpiry,
  planEvidenceDue,
  planFailSignal,
  planPersonChecks,
  planPolicyReview,
  planSigninLost,
  type PolicyReviewFacts,
  type TaskOp,
} from "@comp/compliance/tasks";
import {
  EVIDENCE_FREQUENCIES,
  isOneOf,
  PERSON_CHECK_KINDS,
  PERSON_CHECK_STATUSES,
  PERSON_STATUSES,
  POLICY_STATUSES,
} from "@comp/core/compliance";
import { Effect } from "effect";
import type { StoreError } from "../../../../platform/failures.ts";
import type { ListenerCtx } from "../../listener.ts";
import { DUE_SOON_DAYS } from "../../clock.ts";
import {
  acceptanceFacts,
  evidenceDueFacts,
  failSignalFacts,
  findingTitle,
  ownerOf,
  personCheckFacts,
  readPolicy,
  readSignin,
} from "./task-facts-pg.ts";

/**
 * The core task rules (spec 8.4.1) over current rows: each reads its facts and plans with the
 * pure planners of `@comp/compliance/tasks`.
 */

const DAY_MS = 86_400_000;

type Ops = Effect.fn.Return<readonly TaskOp[], StoreError>;

/** The Fail signal rule for one source. */
export const failSignalOps = (ctx: ListenerCtx, sourceKind: string, sourceId: string) =>
  failSignalFacts(ctx.tx, ctx.workspaceId, sourceKind, sourceId).pipe(Effect.map(planFailSignal));

/**
 * The Evidence due rule for one item. `reconcile` plans it as the clock would have: an item that
 * is due soon or expired gets its task, so a clock gap longer than its window loses nothing.
 */
export const evidenceDueOps = Effect.fnUntraced(function* (
  ctx: ListenerCtx,
  evidenceId: string,
  trigger: "due" | "proof" | "reconcile",
): Ops {
  const { tx, workspaceId, now } = ctx;
  const facts = yield* evidenceDueFacts(tx, workspaceId, evidenceId);

  if (!facts || !isOneOf(EVIDENCE_FREQUENCIES, facts.evidence.frequency)) return [];

  const { evidence, proofs, control } = facts;

  // The status from the proofs themselves: `control-state` may not have written it yet.
  const derived = evidenceState(proofs, facts.evidence.frequency, now);

  const due = derived.status === "due_soon" || derived.status === "expired";

  return planEvidenceDue({
    trigger: trigger === "reconcile" ? (due ? "due" : "proof") : trigger,
    evidence: {
      id: evidence.id,
      name: evidence.name,
      applicable: evidence.notApplicableReason === null,
      paused: evidence.automationPausedAt !== null,
      status: derived.status,
      validUntil: derived.validUntil,
      ownerUserId: evidence.ownerUserId,
    },
    firstControl: control ? { id: control.id, ownerUserId: control.ownerUserId } : null,
  });
});

/**
 * The Acceptance expiry rule for one risk (8.4.1). The task stays open once the acceptance has
 * lapsed: only a new acceptance that outlasts the notice, or the risk's close, ends it.
 * `reconcile` plans it from the live acceptance as the clock and the events would have.
 */
export const acceptanceOps = Effect.fnUntraced(function* (
  ctx: ListenerCtx,
  riskId: string,
  trigger: "expiring" | "accepted" | "closed" | "reconcile",
): Ops {
  const { tx, workspaceId, now } = ctx;
  const facts = yield* acceptanceFacts(tx, workspaceId, riskId);

  if (!facts) {
    const close: TaskOp = {
      op: "close",
      rule: "acceptance_expiry",
      subjectRef: acceptanceExpiryRef(riskId),
    };

    return [close];
  }

  const { risk, live } = facts;
  const open = risk.status === "open" && risk.archivedAt === null;

  // Reconcile with no live acceptance has nothing to open; a closed risk still closes its task.
  if (trigger === "reconcile" && !live && open) return [];

  const expiresAt = live?.expiresAt ?? null;

  // An acceptance that has lapsed, or expires within the notice, keeps the task; a new one that
  // outlasts the notice ends it.
  const inNotice =
    expiresAt !== null && expiresAt.getTime() - now.getTime() <= DUE_SOON_DAYS * DAY_MS;

  const effective =
    (trigger === "accepted" || trigger === "reconcile") && inNotice
      ? "expiring"
      : trigger === "reconcile"
        ? "accepted"
        : trigger;

  // A finding's risk is renewed or fixed on its check and resource (spec 9.1.6), whatever the
  // risk's own title says.
  const title =
    risk.sourceKind === "vendor_finding" && risk.sourceId
      ? yield* findingTitle(tx, workspaceId, risk.sourceId)
      : risk.title;

  return planAcceptanceExpiry({
    trigger: effective,
    risk: {
      id: risk.id,
      title,
      ownerUserId: risk.ownerUserId,
      open,
      sourceKind: risk.sourceKind,
    },
    expiresAt,
    workspaceOwnerUserId: yield* ownerOf(tx, workspaceId),
  });
});

/**
 * A person's checks as the person check rule reads them. Policy acknowledgements count only
 * when they cover every published version; with no published policy there is nothing to
 * acknowledge, which counts as done.
 */
export const personCheckOps = Effect.fnUntraced(function* (
  ctx: ListenerCtx,
  personId: string,
): Ops {
  const { tx, workspaceId, now } = ctx;
  const facts = yield* personCheckFacts(tx, workspaceId, personId);

  if (!facts) return [];

  const { person, manager, versions } = facts;

  const checks = facts.checks.flatMap((row) =>
    isOneOf(PERSON_CHECK_KINDS, row.kind) && isOneOf(PERSON_CHECK_STATUSES, row.status)
      ? [
          {
            kind: row.kind,
            subjectId: row.subjectId,
            status: row.status,
            validUntil: row.validUntil,
          },
        ]
      : [],
  );

  const acks = checks.filter(
    (check) => check.kind === "policy_acknowledgement" && isCountingCheck(check, now),
  );

  const acknowledged =
    versions.length === 0 ||
    acks.some((check) => check.subjectId === null && check.status === "exempt") ||
    versions.every((version) => acks.some((check) => check.subjectId === version));

  const counted = [
    ...checks.filter((check) => check.kind !== "policy_acknowledgement"),
    ...(acknowledged
      ? [{ kind: "policy_acknowledgement" as const, status: "passed" as const, validUntil: null }]
      : []),
  ];

  const status = isOneOf(PERSON_STATUSES, person.status) ? person.status : "active";

  return planPersonChecks(
    {
      person: {
        id: person.id,
        name: person.name,
        // An archived person leaves every scope, which closes their tasks.
        status: person.archivedAt === null ? status : "left",
        leftAt: person.archivedAt === null ? person.leftAt : null,
        startedAt: person.startedAt,
        createdAt: person.createdAt,
        managerUserId: manager?.userId ?? null,
      },
      checks: counted,
      workspaceOwnerUserId: yield* ownerOf(tx, workspaceId),
    },
    now,
  );
});

/** The Policy review rule for one policy. */
export const policyReviewOps = Effect.fnUntraced(function* (
  ctx: ListenerCtx,
  policyId: string,
  trigger: PolicyReviewFacts["trigger"],
): Ops {
  const { tx, workspaceId, now } = ctx;
  const policy = yield* readPolicy(tx, workspaceId, policyId);

  if (!policy) return [];

  return planPolicyReview(
    {
      trigger,
      policy: {
        id: policy.id,
        name: policy.name,
        status: isOneOf(POLICY_STATUSES, policy.status) ? policy.status : "draft",
        ownerUserId: policy.ownerUserId,
        nextReviewAt: policy.nextReviewAt,
      },
      workspaceOwnerUserId: yield* ownerOf(tx, workspaceId),
    },
    now,
  );
});

/** The task of a browser sign-in that needs a sign-in (ADR 0058). */
export const signinLostOps = Effect.fnUntraced(function* (
  ctx: Pick<ListenerCtx, "tx" | "workspaceId">,
  signinId: string,
): Ops {
  const { tx, workspaceId } = ctx;
  const signin = yield* readSignin(tx, workspaceId, signinId);

  return planSigninLost({
    signinId,
    signin: signin
      ? {
          label: signin.label,
          status:
            signin.status === "needs_login" || signin.status === "paused"
              ? signin.status
              : "active",
          ownerUserId: signin.ownerUserId,
          lostAt: signin.lostAt,
        }
      : null,
    workspaceOwnerUserId: yield* ownerOf(tx, workspaceId),
  });
});
