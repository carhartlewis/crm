import { decodePolicyFacts } from "@comp/compliance/policy-facts";
import { isOneOf, POLICY_FACTS, POLICY_VERSION_SOURCES } from "@comp/core/compliance";
import { ID_PREFIXES } from "@comp/core/ids";
import { invalid, requireId } from "../compliance/context.ts";
import { type ComplianceDeps, complianceRead, complianceWrite } from "../compliance/context-pg.ts";
import { draftFacts, nextReviewAt, requireDecider } from "./policies-rules.ts";
import type { PoliciesStoreService } from "./policies-store.ts";
import { policyOf, versionOf } from "./policy-rows-pg.ts";

/**
 * Policy versions (spec 4.6, 9.4, 9.8): any member drafts; the approver, owners and admins
 * publish or decline. Publishing supersedes the old version and sets the next review date.
 * Unpublishing takes the published version back to `approved`, so publishing it again keeps its
 * signatures.
 */
export function pgPolicyVersions(
  deps: ComplianceDeps,
): Pick<PoliciesStoreService, "draftVersion" | "getVersion" | "publish" | "unpublish" | "decline"> {
  const write = complianceWrite(deps);
  const read = complianceRead(deps);

  return {
    draftVersion: (actor, policyId, input, source = "member") =>
      write(actor, "draft policy version", async (ctx) => {
        const { tx, caller } = ctx;
        const { workspaceId } = caller;
        const id = requireId(ID_PREFIXES.policy_version, input.id, "version");
        const known = await tx.orm.public.PolicyVersion.where({ id }).first();

        if (known) {
          if (known.workspaceId !== workspaceId || known.policyId !== policyId) {
            throw invalid("That version id is taken.");
          }

          return;
        }

        const policy = await policyOf(ctx, policyId);

        if (policy.status === "archived") throw invalid("This policy is archived.");

        const body = input.body.trim();

        if (body === "") throw invalid("The policy text cannot be empty.");

        const current = decodePolicyFacts(policy.facts);
        const facts = draftFacts(current.ok ? current.facts : {}, input);
        const driftFact = input.drift_fact ?? null;

        // A newer drift draft of the same fact replaces the one still waiting for a decision.
        if (driftFact !== null) {
          await tx.orm.public.PolicyVersion.where({
            workspaceId,
            policyId,
            source: "drift",
            driftFact,
            status: "draft",
          }).updateAll({ status: "superseded" });
        }

        const last = await tx.orm.public.PolicyVersion.where({ workspaceId, policyId })
          .orderBy((row) => row.revision.desc())
          .first();

        await tx.orm.public.PolicyVersion.create({
          id,
          workspaceId,
          policyId,
          revision: (last?.revision ?? 0) + 1,
          body,
          source: driftFact === null ? source : "drift",
          driftFact,
          facts,
          status: "draft",
          createdById: caller.userId,
        });

        if (policy.status === "draft") {
          await tx.orm.public.Policy.where({ id: policyId }).update({
            status: "in_review",
            updatedAt: ctx.now,
          });
        }
      }),

    getVersion: (actor, policyId, versionId) =>
      read(actor, "read policy version", async (ctx) => {
        const version = await versionOf(ctx, policyId, versionId);

        const facts = decodePolicyFacts(version.facts);

        return {
          id: version.id,
          policy_id: version.policyId,
          revision: version.revision,
          status: version.status,
          source: isOneOf(POLICY_VERSION_SOURCES, version.source) ? version.source : "member",
          drift_fact:
            version.driftFact !== null && isOneOf(POLICY_FACTS, version.driftFact)
              ? version.driftFact
              : null,
          facts: facts.ok ? facts.facts : {},
          body: version.body,
        };
      }),

    publish: (actor, policyId, versionId) =>
      write(actor, "publish policy", async (ctx) => {
        const { tx, caller, now, event } = ctx;
        const policy = await policyOf(ctx, policyId);

        requireDecider(caller, policy.approverUserId);

        if (policy.status === "archived") throw invalid("This policy is archived.");

        const version = await versionOf(ctx, policyId, versionId);

        if (version.status === "published") return;

        if (version.status !== "draft" && version.status !== "approved") {
          throw invalid("Only a draft can be published.");
        }

        if (policy.publishedVersionId) {
          await tx.orm.public.PolicyVersion.where({ id: policy.publishedVersionId }).update({
            status: "superseded",
          });
        }

        await tx.orm.public.PolicyVersion.where({ id: versionId }).update({
          status: "published",
          approvedById: caller.userId,
          publishedAt: now,
        });

        // The published text's tool facts become the policy's, which drift compares with the
        // tools in use (spec 9.4).
        const facts = decodePolicyFacts(version.facts);
        const current = decodePolicyFacts(policy.facts);

        await tx.orm.public.Policy.where({ id: policyId }).update({
          status: "published",
          publishedVersionId: versionId,
          facts: facts.ok ? facts.facts : current.ok ? current.facts : {},
          nextReviewAt: nextReviewAt(now, policy.reviewFrequency),
          updatedAt: now,
        });

        await event({ type: "policy.published", subjectId: policyId, payload: { versionId } });
      }),

    unpublish: (actor, policyId) =>
      write(actor, "unpublish policy", async (ctx) => {
        const { tx, caller, now, event } = ctx;
        const policy = await policyOf(ctx, policyId);

        requireDecider(caller, policy.approverUserId);

        const versionId = policy.publishedVersionId;

        if (!versionId) return;

        // Approved, not draft: it waits for no decision, and publishing it again keeps every
        // signature, which names this version.
        await tx.orm.public.PolicyVersion.where({ id: versionId }).update({ status: "approved" });

        const pending = await tx.orm.public.PolicyVersion.where({
          workspaceId: caller.workspaceId,
          policyId,
          status: "draft",
        }).first();

        await tx.orm.public.Policy.where({ id: policyId }).update({
          status: policy.status === "archived" ? "archived" : pending ? "in_review" : "draft",
          publishedVersionId: null,
          updatedAt: now,
        });

        await event({ type: "policy.unpublished", subjectId: policyId, payload: { versionId } });
      }),

    decline: (actor, policyId, versionId) =>
      write(actor, "decline policy", async (ctx) => {
        const { tx, caller, now, event } = ctx;
        const policy = await policyOf(ctx, policyId);

        requireDecider(caller, policy.approverUserId);

        const version = await versionOf(ctx, policyId, versionId);

        if (version.status === "declined") return;

        if (version.status !== "draft" && version.status !== "approved") {
          throw invalid("Only a draft can be declined.");
        }

        await tx.orm.public.PolicyVersion.where({ id: versionId }).update({ status: "declined" });

        const pending = await tx.orm.public.PolicyVersion.where({
          workspaceId: caller.workspaceId,
          policyId,
          status: "draft",
        }).first();

        if (policy.status === "in_review" && !pending) {
          await tx.orm.public.Policy.where({ id: policyId }).update({
            status: "draft",
            updatedAt: now,
          });
        }

        await event({ type: "policy.declined", subjectId: policyId, payload: { versionId } });
      }),
  };
}
