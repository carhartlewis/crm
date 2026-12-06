import {
  type DriftTaskOp,
  decodePolicyFacts,
  isDrift,
  planPolicyDrift,
  policyDriftRef,
} from "@comp/compliance/policy-facts";
import { openedAt } from "@comp/compliance/tasks";
import { isOneOf, POLICY_FACTS, POLICY_STATUSES, type PolicyFact } from "@comp/core/compliance";
import type { HubEvent } from "@comp/core/events";
import { Effect } from "effect";
import type { StoreError } from "../../../../platform/failures.ts";
import type { DbTx } from "../../../../platform/txid.ts";
import { openItems } from "../../writers/tasks-pg.ts";
import { observedTools } from "../policy-drift-pg.ts";
import { ownerOf, readPolicy, readPolicyVersion } from "./task-facts-pg.ts";

/**
 * The Policy drift task rule (spec 8.4.1) over current rows, for the `tasks` listener: it opens on
 * `policy.drift_detected` for the policy owner, due in 30 days, and closes on
 * `policy.drift_resolved` or when the drift draft of that fact is published or declined. The
 * listener locks `policy:<policyId>` before it calls these, and applies the result through
 * `TaskWriter`.
 */

interface Scope {
  readonly tx: DbTx;
  readonly workspaceId: string;
}

type DriftOps = Effect.fn.Return<readonly DriftTaskOp[], StoreError>;

const planFor = Effect.fnUntraced(function* (
  scope: Scope,
  policyId: string,
  fact: PolicyFact,
  trigger: "detected" | "resolved" | "decided",
  detectedAt: Date,
): DriftOps {
  const { tx, workspaceId } = scope;
  const policy = yield* readPolicy(tx, workspaceId, policyId);

  if (!policy) return [];

  // A detection is read against current rows: tools changed back since, or a published fix,
  // open nothing.
  const facts = decodePolicyFacts(policy.facts);
  const value = facts.ok ? facts.facts[fact] : undefined;

  const drifting =
    trigger === "detected" &&
    value !== undefined &&
    isDrift(value, (yield* observedTools(tx, workspaceId))[fact]);

  return planPolicyDrift({
    trigger,
    fact,
    policy: {
      id: policy.id,
      name: policy.name,
      status: isOneOf(POLICY_STATUSES, policy.status) ? policy.status : "draft",
      ownerUserId: policy.ownerUserId,
    },
    drifting,
    detectedAt,
    workspaceOwnerUserId: yield* ownerOf(tx, workspaceId),
  });
});

/** The drift fact of a decided version, when it is a drift draft. */
const driftFactOf = Effect.fnUntraced(function* (
  scope: Scope,
  policyId: string,
  versionId: string,
) {
  const version = yield* readPolicyVersion(scope.tx, scope.workspaceId, policyId, versionId);

  return version?.source === "drift" &&
    version.driftFact !== null &&
    isOneOf(POLICY_FACTS, version.driftFact)
    ? version.driftFact
    : null;
});

/** The rule's operations for one event; none for an event it does not handle. */
export const policyDriftTaskOps = Effect.fnUntraced(function* (
  scope: Scope,
  event: HubEvent,
): DriftOps {
  switch (event.type) {
    case "policy.drift_detected":
      return yield* planFor(
        scope,
        event.subjectId,
        event.payload.fact,
        "detected",
        event.occurredAt,
      );
    case "policy.drift_resolved":
      return yield* planFor(
        scope,
        event.subjectId,
        event.payload.fact,
        "resolved",
        event.occurredAt,
      );
    case "policy.published":
    case "policy.declined": {
      const fact = yield* driftFactOf(scope, event.subjectId, event.payload.versionId);

      return fact ? yield* planFor(scope, event.subjectId, fact, "decided", event.occurredAt) : [];
    }

    case "policy.unpublished":
    case "policy.archived": {
      // An unpublished or archived policy drifts no more.
      const planned = yield* Effect.forEach(
        POLICY_FACTS,
        (fact) => planFor(scope, event.subjectId, fact, "resolved", event.occurredAt),
        { concurrency: "unbounded" },
      );

      return planned.flat();
    }

    default:
      return [];
  }
});

/**
 * For reconcile: closes each open drift task whose policy is gone, archived or no longer drifts
 * on its fact. It opens none: a drift whose task was closed by a decision stays closed.
 */
export const policyDriftReconcileOps = Effect.fnUntraced(function* (scope: Scope): DriftOps {
  const { tx, workspaceId } = scope;

  const open = (yield* openItems(tx, workspaceId)).filter((item) =>
    item.ref.startsWith("policy_drift:"),
  );

  const ops: DriftTaskOp[] = [];

  // Reads, one task after another.
  for (const item of open) {
    const [, policyId = "", fact = ""] = item.ref.split(":");

    if (!isOneOf(POLICY_FACTS, fact)) continue;

    const planned = yield* planFor(scope, policyId, fact, "detected", openedAt(item));
    const gone = planned.length === 0;

    if (gone || planned.every((op) => op.op === "close")) {
      ops.push({ op: "close", rule: "policy_drift", subjectRef: policyDriftRef(policyId, fact) });
    }
  }

  return ops;
});
