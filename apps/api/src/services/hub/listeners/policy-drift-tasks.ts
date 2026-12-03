import {
  type DriftTaskOp,
  decodePolicyFacts,
  isDrift,
  planPolicyDrift,
  policyDriftRef,
} from "@comp/compliance/policy-facts";
import { isOneOf, POLICY_FACTS, POLICY_STATUSES, type PolicyFact } from "@comp/core/compliance";
import type { HubEvent } from "@comp/core/events";
import { workspaceOwner } from "../../compliance/context.ts";
import type { DbTx } from "../../txid.ts";
import { HUB_TASK_PRODUCER } from "../writers/tasks.ts";
import { observedTools } from "./policy-drift.ts";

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

async function planFor(
  scope: Scope,
  policyId: string,
  fact: PolicyFact,
  trigger: "detected" | "resolved" | "decided",
  detectedAt: Date,
) {
  const { tx, workspaceId } = scope;
  const policy = await tx.orm.public.Policy.where({ workspaceId, id: policyId }).first();

  if (!policy) return [];

  // A detection is read against current rows: tools changed back since, or a published fix,
  // open nothing.
  const facts = decodePolicyFacts(policy.facts);
  const value = facts.ok ? facts.facts[fact] : undefined;

  const drifting =
    trigger === "detected" &&
    value !== undefined &&
    isDrift(value, (await observedTools(tx, workspaceId))[fact]);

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
    workspaceOwnerUserId: await workspaceOwner(tx, workspaceId),
  });
}

/** The drift fact of a decided version, when it is a drift draft. */
async function driftFactOf(scope: Scope, policyId: string, versionId: string) {
  const version = await scope.tx.orm.public.PolicyVersion.where({
    workspaceId: scope.workspaceId,
    policyId,
    id: versionId,
  })
    .select("source", "driftFact")
    .first();

  return version?.source === "drift" &&
    version.driftFact !== null &&
    isOneOf(POLICY_FACTS, version.driftFact)
    ? version.driftFact
    : null;
}

/** The rule's operations for one event; none for an event it does not handle. */
export async function policyDriftTaskOps(
  scope: Scope,
  event: HubEvent,
): Promise<readonly DriftTaskOp[]> {
  switch (event.type) {
    case "policy.drift_detected":
      return planFor(scope, event.subjectId, event.payload.fact, "detected", event.occurredAt);
    case "policy.drift_resolved":
      return planFor(scope, event.subjectId, event.payload.fact, "resolved", event.occurredAt);
    case "policy.published":
    case "policy.declined": {
      const fact = await driftFactOf(scope, event.subjectId, event.payload.versionId);

      return fact ? planFor(scope, event.subjectId, fact, "decided", event.occurredAt) : [];
    }

    case "policy.archived":
      // An archived policy drifts no more.
      return (
        await Promise.all(
          POLICY_FACTS.map((fact) =>
            planFor(scope, event.subjectId, fact, "resolved", event.occurredAt),
          ),
        )
      ).flat();
    default:
      return [];
  }
}

/**
 * For reconcile: closes each open drift task whose policy is gone, archived or no longer drifts
 * on its fact. It opens none: a drift whose task was closed by a decision stays closed.
 */
export async function policyDriftReconcileOps(scope: Scope): Promise<readonly DriftTaskOp[]> {
  const { tx, workspaceId } = scope;

  const open = await tx.orm.public.Task.where({ workspaceId, producer: HUB_TASK_PRODUCER })
    .where((row) => row.subjectRef.like("policy_drift:%"))
    .where((row) => row.status.in(["open", "in_progress"]))
    .select("subjectRef", "createdAt")
    .all();

  const ops: DriftTaskOp[] = [];

  for (const task of open) {
    const [, policyId = "", fact = ""] = task.subjectRef?.split(":") ?? [];

    if (!isOneOf(POLICY_FACTS, fact)) continue;

    // oxlint-disable-next-line no-await-in-loop -- reads, one task after another.
    const planned = await planFor(scope, policyId, fact, "detected", task.createdAt);
    const gone = planned.length === 0;

    if (gone || planned.every((op) => op.op === "close")) {
      ops.push({ op: "close", rule: "policy_drift", subjectRef: policyDriftRef(policyId, fact) });
    }
  }

  return ops;
}
