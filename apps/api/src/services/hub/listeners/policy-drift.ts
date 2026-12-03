import {
  decodePolicyFacts,
  driftChecks,
  type ObservedTools,
  observedToolsOf,
  onDomain,
  planDriftEvents,
  policyDriftRef,
  websiteDomain,
} from "@comp/compliance/policy-facts";
import { PolicyFact } from "@comp/core/compliance";
import type { Db } from "@comp/core/db";
import { Option, Schema } from "effect";
import type { DbTx } from "../../txid.ts";
import { HUB_TASK_PRODUCER } from "../writers/tasks.ts";
import { advisoryLock } from "../writers/columns.ts";
import type { Listener, ListenerCtx } from "../listener.ts";
import { step, unique } from "./run.ts";

/**
 * `policy-drift` (spec 8.4, 9.4): compares the facts of every published policy with the tools the
 * workspace is seen to use, after any vendor change. No `prepare` and no agent, so drift is found
 * while the agent is off. It emits `policy.drift_detected` once per policy, fact and observed set
 * (`drift:<policyId>:<fact>:<observedHash>`), and `policy.drift_resolved` when a fact with an
 * open drift matches again. `tasks` opens the drift task; `policy-draft` starts the draft.
 */

/** What `observedTools` reads through: a transaction, or the client outside one. */
export type Reader = Pick<Db, "orm"> | Pick<DbTx, "orm">;

/** Connections that show a tool is in use: a lost one still is, a paused one is set aside. */
const IN_USE_CONNECTIONS = ["active", "needs_reconnect"];

/**
 * The tools a workspace is seen to use for each fact (spec 9.4): its active vendors by
 * `vendor.integration`, the workspace connections of those vendors by integration id, and the
 * sign-in providers of members whose address is on the workspace website's domain.
 */
export async function observedTools(db: Reader, workspaceId: string): Promise<ObservedTools> {
  const orm = db.orm.public;

  const vendors = await orm.Vendor.where({ workspaceId })
    .where((row) => row.status.in(["in_review", "approved", "active"]))
    .select("id", "integration")
    .all();

  const active = new Set(vendors.map((vendor) => vendor.id));

  const connections = await orm.Connection.where({ workspaceId })
    .where((row) => row.userId.isNull())
    .where((row) => row.status.in(IN_USE_CONNECTIONS))
    .select("vendorId", "integration")
    .all();

  const integrations = [
    ...vendors.flatMap((vendor) => (vendor.integration ? [vendor.integration] : [])),
    ...connections
      .filter((connection) => active.has(connection.vendorId))
      .map((connection) => connection.integration),
  ];

  return observedToolsOf({
    integrations: unique(integrations),
    signInProviders: await signInProviders(db, workspaceId),
  });
}

/** The sign-in providers of the members on the workspace website's domain. */
async function signInProviders(db: Reader, workspaceId: string) {
  const orm = db.orm.public;
  const workspace = await orm.Workspace.where({ id: workspaceId }).select("website").first();
  const domain = workspace ? websiteDomain(workspace.website) : null;

  if (!domain) return [];

  const members = await orm.Member.where({ organizationId: workspaceId }).select("userId").all();

  if (members.length === 0) return [];

  const users = await orm.User.where((row) => row.id.in(members.map((member) => member.userId)))
    .select("id", "email")
    .all();

  const onWebsite = users.filter((user) => onDomain(user.email, domain)).map((user) => user.id);

  if (onWebsite.length === 0) return [];

  const accounts = await orm.Account.where((row) => row.userId.in(onWebsite))
    .select("providerId")
    .all();

  return unique(accounts.map((account) => account.providerId));
}

/** The published policies and the facts their text uses. */
export async function publishedPolicyFacts(db: Reader, workspaceId: string) {
  const policies = await db.orm.public.Policy.where({ workspaceId, status: "published" })
    .select("id", "facts")
    .all();

  return policies.flatMap((policy) => {
    const decoded = decodePolicyFacts(policy.facts);

    return decoded.ok ? [{ id: policy.id, facts: decoded.facts }] : [];
  });
}

const DRIFT_EVENT_TYPES = ["policy.drift_detected", "policy.drift_resolved"];

/**
 * Whether a drift of this policy and fact is open: the newest drift event for it is a detection.
 * Events are pruned a week after they are handled, so without one the open drift task answers;
 * by then `tasks` has handled the detection.
 */
async function driftOpen(tx: DbTx, workspaceId: string, policyId: string, fact: PolicyFact) {
  const events = await tx.orm.public.WorkflowEvent.where({ workspaceId, subjectId: policyId })
    .where((row) => row.type.in(DRIFT_EVENT_TYPES))
    .select("type", "payload", "occurredAt", "id")
    .all();

  const newest = events
    .filter((event) => Option.getOrNull(decodeDriftPayload(event.payload))?.fact === fact)
    .toSorted(
      (a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || (b.id < a.id ? -1 : 1),
    )[0];

  if (newest) return newest.type === "policy.drift_detected";

  const task = await tx.orm.public.Task.where({
    workspaceId,
    producer: HUB_TASK_PRODUCER,
    subjectRef: policyDriftRef(policyId, fact),
  })
    .where((row) => row.status.in(["open", "in_progress"]))
    .select("id")
    .first();

  return task !== null;
}

/** A stored drift event's payload, read for its fact. */
const decodeDriftPayload = Schema.decodeUnknownOption(Schema.Struct({ fact: PolicyFact }));

/** Checks every published policy against the tools in use and records the drift events. */
export async function detectDrift(ctx: ListenerCtx) {
  const { tx, workspaceId } = ctx;

  // One check of a workspace at a time: a delivery and a reconcile could otherwise both decide
  // from the same rows.
  await advisoryLock(tx, `${workspaceId}:policy-drift`);

  const policies = await publishedPolicyFacts(tx, workspaceId);

  if (policies.length === 0) return;

  const checks = driftChecks(policies, await observedTools(tx, workspaceId));
  const open = new Set<string>();

  for (const check of checks) {
    // oxlint-disable-next-line no-await-in-loop -- a few facts, read one after another.
    if (!check.drift && (await driftOpen(tx, workspaceId, check.policyId, check.fact))) {
      open.add(`${check.policyId}:${check.fact}`);
    }
  }

  const events = planDriftEvents(checks, (policyId, fact) => open.has(`${policyId}:${fact}`));

  for (const event of events) {
    // oxlint-disable-next-line no-await-in-loop -- recorded in order.
    await ctx.emit({
      type: event.type,
      subjectId: event.policyId,
      payload: { fact: event.fact },
      dedupeKey: event.dedupeKey,
    });
  }
}

export const policyDrift: Listener = {
  id: "policy-drift",
  version: 1,
  events: [
    "vendor.connected",
    "vendor.disconnected",
    "vendor.created",
    "vendor.updated",
    "vendor.archived",
  ],
  emits: ["policy.drift_detected", "policy.drift_resolved"],
  // Every vendor change of a workspace is one check of its policies, in order.
  subject: (event) => event.workspaceId,
  apply: (_events, _prepared, ctx) => step("policy-drift", () => detectDrift(ctx)),
  reconcile: (_workspaceId, ctx) => step("policy-drift", () => detectDrift(ctx)),
};
