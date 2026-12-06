import { ID_PREFIXES } from "@comp/core/ids";
import { POLICY_FIELDS } from "@comp/core/records";
import {
  fieldValue,
  invalid,
  notFound,
  optionalText,
  parseTime,
  requiredValue,
  requireId,
  requireManager,
} from "../compliance/context.ts";
import { type ComplianceDeps, complianceWrite, requireMember } from "../compliance/context-pg.ts";
import { upsertCheck } from "../people/person-checks-pg.ts";
import type { PolicyChange } from "./policies-rules.ts";
import type { PoliciesStoreService } from "./policies-store.ts";
import { policyOf, refreshPolicySignals } from "./policy-rows-pg.ts";

/** Policy records (spec 4.6, 12): create, update with control links, and acknowledge. */
export function pgPolicyRecords(
  deps: ComplianceDeps,
): Pick<PoliciesStoreService, "create" | "update" | "acknowledge"> {
  const write = complianceWrite(deps);

  return {
    create: (actor, input) =>
      write(actor, "create policy", async ({ tx, caller, event }) => {
        const { workspaceId } = caller;
        const id = requireId(ID_PREFIXES.policy, input.id, "policy");
        const known = await tx.orm.public.Policy.where({ id }).first();

        if (known) {
          if (known.workspaceId !== workspaceId) throw invalid("That policy id is taken.");

          return;
        }

        await tx.orm.public.Policy.create({
          id,
          workspaceId,
          name: requiredValue(POLICY_FIELDS.name, input.name),
          description: fieldValue(POLICY_FIELDS.description, input.description) ?? null,
          status: "draft",
          ownerUserId: await requireMember(tx, workspaceId, input.owner_user_id ?? caller.userId),
          approverUserId: await requireMember(tx, workspaceId, input.approver_user_id ?? null),
          reviewFrequency: input.review_frequency ?? "yearly",
          facts: {},
        });

        await event({ type: "policy.created", subjectId: id, payload: {} });
      }),

    update: (actor, id, input) =>
      write(actor, "update policy", async (ctx) => {
        const { tx, caller, now, event } = ctx;
        const { workspaceId } = caller;
        const policy = await policyOf(ctx, id);

        if (input.archived !== undefined) requireManager(caller, "archive policies");

        const archiving = input.archived === true && policy.status !== "archived";
        const restoring = input.archived === false && policy.status === "archived";

        const nextReviewAt =
          input.next_review_at === undefined
            ? policy.nextReviewAt
            : (parseTime(input.next_review_at, "The review date") ?? null);

        const name =
          input.name === undefined ? policy.name : requiredValue(POLICY_FIELDS.name, input.name);

        const description =
          input.description === undefined
            ? policy.description
            : (fieldValue(POLICY_FIELDS.description, input.description) ?? null);

        const ownerUserId =
          input.owner_user_id === undefined
            ? policy.ownerUserId
            : await requireMember(tx, workspaceId, input.owner_user_id);

        const approverUserId =
          input.approver_user_id === undefined
            ? policy.approverUserId
            : await requireMember(tx, workspaceId, input.approver_user_id);

        const frequency = input.review_frequency ?? policy.reviewFrequency;

        await tx.orm.public.Policy.where({ id }).update({
          name,
          description,
          ownerUserId,
          approverUserId,
          classification: input.classification ?? policy.classification,
          audience: input.audience ?? policy.audience,
          reviewFrequency: frequency,
          nextReviewAt,
          status: archiving
            ? "archived"
            : restoring
              ? policy.publishedVersionId
                ? "published"
                : "draft"
              : policy.status,
          updatedAt: now,
        });

        let linksChanged = false;

        if (input.controls !== undefined) {
          const wanted = new Map<string, string | null>();

          for (const link of input.controls) {
            // oxlint-disable-next-line no-await-in-loop -- a few links, each checked in turn.
            const control = await tx.orm.public.Control.where({
              workspaceId,
              id: link.control_id,
            }).first();

            if (!control) throw notFound("control");

            const code = optionalText(link.evidence_code, "The evidence code", 100) ?? null;

            if (code) {
              // oxlint-disable-next-line no-await-in-loop -- as above.
              const item = await tx.orm.public.Evidence.where({ workspaceId, code }).first();

              const served = item
                ? // oxlint-disable-next-line no-await-in-loop -- as above.
                  await tx.orm.public.EvidenceControl.where({
                    workspaceId,
                    evidenceId: item.id,
                    controlId: control.id,
                  }).first()
                : null;

              if (!served) throw invalid(`${code} is not an evidence item of ${control.scfId}.`);
            }

            wanted.set(control.id, code);
          }

          const current = await tx.orm.public.PolicyControl.where({
            workspaceId,
            policyId: id,
          }).all();

          for (const link of current) {
            if (wanted.get(link.controlId) === link.evidenceCode) continue;

            linksChanged = true;

            // oxlint-disable-next-line no-await-in-loop -- a few links, in order.
            await tx.orm.public.PolicyControl.where({
              policyId: id,
              controlId: link.controlId,
            }).delete();
          }

          for (const [controlId, evidenceCode] of wanted) {
            if (
              current.some(
                (link) => link.controlId === controlId && link.evidenceCode === evidenceCode,
              )
            ) {
              continue;
            }

            linksChanged = true;

            // oxlint-disable-next-line no-await-in-loop -- a few links, in order.
            await tx.orm.public.PolicyControl.create({
              workspaceId,
              policyId: id,
              controlId,
              evidenceCode,
            });
          }
        }

        if (archiving) {
          await event({ type: "policy.archived", subjectId: id, payload: {} });

          return;
        }

        const reviewChanged =
          (nextReviewAt?.getTime() ?? null) !== (policy.nextReviewAt?.getTime() ?? null);

        if (linksChanged || reviewChanged || restoring) await refreshPolicySignals(ctx, id);

        // The change that matters most, when one did: a restored or renamed policy changes what
        // a published trust center lists (spec 9.7).
        const change: PolicyChange | null = restoring
          ? "restored"
          : name !== policy.name
            ? "name"
            : description !== policy.description
              ? "description"
              : ownerUserId !== policy.ownerUserId
                ? "owner"
                : approverUserId !== policy.approverUserId
                  ? "approver"
                  : reviewChanged || frequency !== policy.reviewFrequency
                    ? "review"
                    : linksChanged
                      ? "controls"
                      : null;

        if (change) await event({ type: "policy.updated", subjectId: id, payload: { change } });
      }),

    acknowledge: (actor, policyId) =>
      write(actor, "acknowledge policy", async (ctx) => {
        const { tx, caller, now, event } = ctx;
        const { workspaceId } = caller;
        const policy = await policyOf(ctx, policyId);

        if (policy.status !== "published" || !policy.publishedVersionId) {
          throw invalid("Only a published policy can be acknowledged.");
        }

        let person = await tx.orm.public.Person.where({
          workspaceId,
          userId: caller.userId,
        }).first();

        if (!person) {
          const user = await tx.orm.public.User.where({ id: caller.userId }).first();

          if (!user) throw notFound("member");

          const email = user.email.trim().toLowerCase();

          person = (await tx.orm.public.Person.where({ workspaceId, email }).first()) ?? null;

          if (person) {
            await tx.orm.public.Person.where({ id: person.id }).update({
              userId: caller.userId,
              updatedAt: now,
            });
          } else {
            const id = deps.newId(ID_PREFIXES.person);

            person = await tx.orm.public.Person.create({
              id,
              workspaceId,
              userId: caller.userId,
              name: user.name.trim() || email,
              email,
              source: "member",
              status: "active",
            });

            await event({ type: "person.added", subjectId: id, payload: { source: "member" } });
          }
        }

        await upsertCheck(ctx, {
          id: deps.newId(ID_PREFIXES.person_check),
          personId: person.id,
          kind: "policy_acknowledgement",
          subjectId: policy.publishedVersionId,
          status: "passed",
          decidedAt: now,
          validUntil: null,
          fileKey: null,
        });
      }),
  };
}
