import type { Db } from "@comp/core/db";
import { storeCall } from "../../../../platform/failures.ts";
import type { AgentCaller } from "../../../chats/chat-agent.ts";

/** What `policy-draft` reads, outside a transaction: the policy, who acts for it, the event. */

/** A policy by id; null when it is gone. */
export const readPolicy = (db: Db, workspaceId: string, policyId: string) =>
  storeCall("hub.policyDraft.readPolicy", () =>
    db.orm.public.Policy.where({ workspaceId, id: policyId }).first(),
  );

/** Who the session acts for: the policy owner, else its approver, else the workspace owner. */
export const callerFor = (
  db: Db,
  workspaceId: string,
  policy: {
    readonly id: string;
    readonly ownerUserId: string | null;
    readonly approverUserId: string | null;
  },
) =>
  storeCall("hub.policyDraft.callerFor", async (): Promise<AgentCaller | null> => {
    const members = await db.orm.public.Member.where({ organizationId: workspaceId })
      .orderBy((member) => member.createdAt.asc())
      .select("userId", "role")
      .all();

    const isMember = (userId: string | null): userId is string =>
      userId !== null && members.some((member) => member.userId === userId);

    const owner =
      members.find((member) => member.role.split(",").includes("owner"))?.userId ?? null;

    const userId = [policy.ownerUserId, policy.approverUserId, owner].find(isMember);

    if (!userId) return null;

    const user = await db.orm.public.User.where({ id: userId }).select("name", "email").first();

    if (!user) return null;

    return {
      id: userId,
      name: user.name,
      email: user.email,
      workspaceId,
      // Auto: the draft is not risky, so the session saves it without asking anybody.
      permissionMode: "auto",
      record: { kind: "policy", id: policy.id },
    };
  });

/** The dedupe key stored on an event; null when it has none. */
export const eventDedupeKey = (db: Db, eventId: string) =>
  storeCall("hub.policyDraft.eventDedupeKey", async () => {
    const row = await db.orm.public.WorkflowEvent.where({ id: eventId })
      .select("dedupeKey")
      .first();

    return row?.dedupeKey ?? null;
  });
