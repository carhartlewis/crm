import {
  decodePolicyFacts,
  type DriftState,
  driftChecks,
  type ObservedTools,
  observedToolsOf,
  onDomain,
  planDriftEvents,
  websiteDomain,
} from "@comp/compliance/policy-facts";
import { isOneOf, POLICY_FACTS, type PolicyFact } from "@comp/core/compliance";
import type { Db } from "@comp/core/db";
import type { DbTx } from "../../txid.ts";
import { advisoryLock, writePolicyDrift } from "../writers/columns.ts";
import type { Listener, ListenerCtx } from "../listener.ts";
import { step, unique } from "./run.ts";

/**
 * `policy-drift` (spec 8.4, 9.4): compares the facts of every published policy with the tools the
 * workspace is seen to use, after any vendor change and when a policy is published, unpublished or
 * archived.
 * No `prepare` and no agent, so drift is found while the agent is off. Each drift's state is a
 * `policy_drift` row, which only this listener writes: it emits `policy.drift_detected` when a
 * fact starts to drift or drifts from another set of tools
 * (`drift:<policyId>:<fact>:<observedHash>:<detection>`), and `policy.drift_resolved` when an open
 * drift matches again or its policy no longer names the fact. `tasks` opens the drift task;
 * `policy-draft` starts the draft.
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

/** The stored drifts of a workspace's policies (`policy_drift`). */
async function storedDrifts(tx: DbTx, workspaceId: string): Promise<readonly DriftState[]> {
  const rows = await tx.orm.public.PolicyDrift.where({ workspaceId })
    .select("policyId", "fact", "status", "observedHash", "detections")
    .all();

  return rows.flatMap((row) =>
    isOneOf(POLICY_FACTS, row.fact)
      ? [
          {
            policyId: row.policyId,
            fact: row.fact,
            open: row.status === "open",
            observedHash: row.observedHash,
            detections: row.detections,
          },
        ]
      : [],
  );
}

/** The drift of one policy fact as stored, for the draft's operation id; null before any. */
export async function storedDrift(db: Reader, policyId: string, fact: PolicyFact) {
  return db.orm.public.PolicyDrift.where({ policyId, fact })
    .select("observedHash", "detections")
    .first();
}

/** Checks every published policy against the tools in use and records the drift events. */
export async function detectDrift(ctx: ListenerCtx) {
  const { tx, workspaceId } = ctx;

  // One check of a workspace at a time: a delivery and a reconcile could otherwise both decide
  // from the same rows.
  await advisoryLock(tx, `${workspaceId}:policy-drift`);

  const policies = await publishedPolicyFacts(tx, workspaceId);
  const states = await storedDrifts(tx, workspaceId);

  if (policies.length === 0 && !states.some((state) => state.open)) return;

  const checks = driftChecks(policies, await observedTools(tx, workspaceId));

  for (const event of planDriftEvents(checks, states)) {
    // oxlint-disable-next-line no-await-in-loop -- recorded in order.
    await writePolicyDrift(tx, workspaceId, event.state, ctx.now);
    ctx.tally("drifts");
    // oxlint-disable-next-line no-await-in-loop -- as above.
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
  // 2: the drift's state lives in `policy_drift`, and each detection's key counts detections.
  version: 3,
  events: [
    "vendor.connected",
    "vendor.disconnected",
    "vendor.created",
    "vendor.updated",
    "vendor.archived",
    "policy.published",
    "policy.unpublished",
    "policy.archived",
  ],
  emits: ["policy.drift_detected", "policy.drift_resolved"],
  // Every vendor change and every published, unpublished or archived policy of a workspace is one check of
  // its policies, in order.
  subject: (event) => event.workspaceId,
  apply: (_events, _prepared, ctx) => step("policy-drift", () => detectDrift(ctx)),
  reconcile: (_workspaceId, ctx) => step("policy-drift", () => detectDrift(ctx)),
};
