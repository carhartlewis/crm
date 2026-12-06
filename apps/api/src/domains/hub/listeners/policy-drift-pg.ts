import {
  decodePolicyFacts,
  type DriftState,
  type ObservedTools,
  observedToolsOf,
  onDomain,
  websiteDomain,
} from "@comp/compliance/policy-facts";
import { isOneOf, POLICY_FACTS, type PolicyFact } from "@comp/core/compliance";
import type { Db } from "@comp/core/db";
import { storeCall } from "../../../platform/failures.ts";
import type { DbTx } from "../../../platform/txid.ts";
import { unique } from "./run.ts";

/** What `policy-drift`, `policy-draft` and the drift task rule read (spec 9.4). */

/** What `observedTools` reads through: a transaction, or the client outside one. */
export type Reader = Pick<Db, "orm"> | Pick<DbTx, "orm">;

/** Connections that show a tool is in use: a lost one still is, a paused one is set aside. */
const IN_USE_CONNECTIONS = ["active", "needs_reconnect"];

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

/**
 * The tools a workspace is seen to use for each fact (spec 9.4): its active vendors by
 * `vendor.integration`, the workspace connections of those vendors by integration id, and the
 * sign-in providers of members whose address is on the workspace website's domain.
 */
export const observedTools = (db: Reader, workspaceId: string) =>
  storeCall("hub.policyDrift.observedTools", async (): Promise<ObservedTools> => {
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
  });

/** The published policies and the facts their text uses. */
export const publishedPolicyFacts = (db: Reader, workspaceId: string) =>
  storeCall("hub.policyDrift.publishedPolicyFacts", async () => {
    const policies = await db.orm.public.Policy.where({ workspaceId, status: "published" })
      .select("id", "facts")
      .all();

    return policies.flatMap((policy) => {
      const decoded = decodePolicyFacts(policy.facts);

      return decoded.ok ? [{ id: policy.id, facts: decoded.facts }] : [];
    });
  });

/** The stored drifts of a workspace's policies (`policy_drift`). */
export const storedDrifts = (tx: DbTx, workspaceId: string) =>
  storeCall("hub.policyDrift.storedDrifts", async (): Promise<readonly DriftState[]> => {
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
  });

/** The drift of one policy fact as stored, for the draft's operation id; null before any. */
export const storedDrift = (db: Reader, policyId: string, fact: PolicyFact) =>
  storeCall("hub.policyDrift.storedDrift", () =>
    db.orm.public.PolicyDrift.where({ policyId, fact })
      .select("observedHash", "detections")
      .first(),
  );
