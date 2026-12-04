import { decodePolicyFacts } from "@comp/compliance/policy-facts";
import { addMonths } from "@comp/compliance/state";
import {
  isOneOf,
  POLICY_FACTS,
  POLICY_VERSION_SOURCES,
  type PolicyFact,
  type PolicyFacts,
  type PolicyVersionSource,
  type ReviewFrequency,
} from "@comp/core/compliance";
import type { POLICY_CHANGES } from "@comp/core/events";
import { ID_PREFIXES } from "@comp/core/ids";
import { POLICY_FIELDS } from "@comp/core/records";
import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "./compliance/ComplianceKit.ts";
import {
  type Caller,
  type ComplianceDeps,
  type ComplianceError,
  complianceRead,
  complianceWrite,
  fieldValue,
  forbidden,
  invalid,
  isManager,
  notFound,
  optionalText,
  parseTime,
  requiredValue,
  requireId,
  requireManager,
  requireMember,
  txidOf,
  type WriteCtx,
} from "./compliance/context.ts";
import { pgSourceReaders } from "./hub/sources.ts";
import { refreshSource } from "./hub/writers/signals.ts";
import { upsertCheck } from "./People.ts";
import type { Actor } from "./record-writes.ts";

/**
 * Policies and their versions (spec 4.6, 9.8, 12). Any member drafts; the approver, owners and
 * admins publish or decline; a draft never publishes itself, a drift draft included (spec 9.4).
 * A drift draft (`source = drift`) names the fact it fixes; declining it emits
 * `policy.declined`, which closes the drift task. Publishing supersedes the old
 * version and sets the next review date. A member acknowledges the published versions as a
 * `policy_acknowledgement` check on their person.
 */

export interface CreatePolicyInput {
  readonly id: string;
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly owner_user_id?: string | null | undefined;
  readonly approver_user_id?: string | null | undefined;
  readonly review_frequency?: ReviewFrequency | undefined;
}

export interface UpdatePolicyInput {
  readonly classification?: string | undefined;
  readonly audience?: string | undefined;
  readonly name?: string | undefined;
  readonly description?: string | null | undefined;
  readonly owner_user_id?: string | null | undefined;
  readonly approver_user_id?: string | null | undefined;
  readonly review_frequency?: ReviewFrequency | undefined;
  readonly next_review_at?: string | null | undefined;
  readonly controls?:
    | readonly { readonly control_id: string; readonly evidence_code?: string | null | undefined }[]
    | undefined;
  readonly archived?: boolean | undefined;
}

export interface PolicyVersionDetail {
  readonly id: string;
  readonly policy_id: string;
  readonly revision: number;
  readonly status: string;
  readonly source: PolicyVersionSource;
  readonly drift_fact: PolicyFact | null;
  readonly facts: PolicyFacts;
  readonly body: string;
}

export interface DraftVersionInput {
  readonly id: string;
  readonly body: string;
  /**
   * The tool facts the draft's text uses (spec 9.4); publishing copies them to `policy.facts`.
   * Left out, the draft keeps the policy's current facts.
   */
  readonly facts?: PolicyFacts | undefined;
  /**
   * A drift draft: the fact it brings back in line with the tools in use. The version's source is
   * then `drift`, and its facts must give that fact's new value.
   */
  readonly drift_fact?: PolicyFact | undefined;
}

type Written = Effect.Effect<{ readonly txid: number }, ComplianceError>;

export interface PoliciesService {
  readonly create: (actor: Actor, input: CreatePolicyInput) => Written;
  readonly update: (actor: Actor, id: string, input: UpdatePolicyInput) => Written;
  readonly draftVersion: (
    actor: Actor,
    policyId: string,
    input: DraftVersionInput,
    source?: PolicyVersionSource,
  ) => Written;
  readonly workingCopy: (
    actor: Actor,
    id: string,
    base: string,
  ) => Effect.Effect<{ body: string | null; revision: number }, ComplianceError>;
  readonly saveWorkingCopy: (
    actor: Actor,
    id: string,
    base: string,
    input: { body: string; revision: number },
  ) => Written;
  readonly comment: (
    actor: Actor,
    policyId: string,
    input: { id: string; body: string; quote?: string | undefined; parentId?: string | undefined },
  ) => Written;
  readonly resolveComment: (
    actor: Actor,
    policyId: string,
    id: string,
    resolved: boolean,
  ) => Written;
  readonly getVersion: (
    actor: Actor,
    policyId: string,
    versionId: string,
  ) => Effect.Effect<PolicyVersionDetail, ComplianceError>;
  readonly publish: (actor: Actor, policyId: string, versionId: string) => Written;
  readonly decline: (actor: Actor, policyId: string, versionId: string) => Written;
  readonly acknowledge: (actor: Actor, policyId: string) => Written;
}

const REVIEW_MONTHS: Readonly<Record<ReviewFrequency, number>> = {
  quarterly: 3,
  semi_annual: 6,
  yearly: 12,
};

const reviewFrequency = (value: string): ReviewFrequency =>
  value === "quarterly" || value === "semi_annual" ? value : "yearly";

/** The approver, owners and admins decide a policy's drafts. */
function requireDecider(caller: Caller, approverUserId: string | null) {
  if (caller.userId !== approverUserId && !isManager(caller.role)) {
    throw forbidden("Only the policy's approver, owners and admins can publish or decline it.");
  }
}

/** A policy change that its signals read, recomputed here as a `SignalWriter` library call. */
type PolicyChange = (typeof POLICY_CHANGES)[number];

async function refreshPolicySignals(ctx: WriteCtx, policyId: string) {
  await refreshSource(
    ctx.tx,
    { workspaceId: ctx.caller.workspaceId, now: ctx.now, emit: ctx.event },
    pgSourceReaders(() => ctx.now),
    "policy",
    policyId,
  );
}

/**
 * The facts a new version stores: the draft's own, else the policy's current ones. A drift draft
 * must give the new value of the fact it fixes.
 */
function draftFacts(current: PolicyFacts, input: DraftVersionInput): PolicyFacts {
  if (input.drift_fact !== undefined && input.facts?.[input.drift_fact] === undefined) {
    throw invalid(`A drift draft gives the new ${input.drift_fact} in its facts.`);
  }

  return input.facts ?? current;
}

/** The caller's workspace's policy, or a refusal. */
async function policyOf(ctx: Pick<WriteCtx, "tx" | "caller">, id: string) {
  const policy = await ctx.tx.orm.public.Policy.where({
    workspaceId: ctx.caller.workspaceId,
    id,
  }).first();

  if (!policy) throw notFound("policy");

  return policy;
}

/** One version of the policy, or a refusal. */
async function versionOf(ctx: Pick<WriteCtx, "tx" | "caller">, policyId: string, id: string) {
  const version = await ctx.tx.orm.public.PolicyVersion.where({
    workspaceId: ctx.caller.workspaceId,
    policyId,
    id,
  }).first();

  if (!version) throw notFound("policy version");

  return version;
}

export function makePolicies(deps: ComplianceDeps): PoliciesService {
  const write = complianceWrite(deps);
  const read = complianceRead(deps);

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
      }).pipe(Effect.map(txidOf)),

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
      }).pipe(Effect.map(txidOf)),

    workingCopy: (actor, policyId, base) =>
      read(actor, "read policy working copy", async (ctx) => {
        await policyOf(ctx, policyId);

        return (
          (await ctx.tx.orm.public.PolicyWorkingCopy.where({ policyId, base })
            .select("body", "revision")
            .first()) ?? { body: null, revision: 0 }
        );
      }),
    saveWorkingCopy: (actor, policyId, base, input) =>
      write(actor, "save policy working copy", async (ctx) => {
        const policy = await policyOf(ctx, policyId);

        if (policy.status === "archived") throw invalid("This policy is archived.");

        if (base !== "new") await versionOf(ctx, policyId, base);
        await ctx.tx.execute(
          ctx.tx.raw.sql`SELECT pg_advisory_xact_lock(hashtextextended(${policyId},0))`
            .affectedCount()
            .build(),
        );
        const copies = ctx.tx.orm.public.PolicyWorkingCopy;
        const current = await copies.where({ policyId, base }).first();

        if ((current?.revision ?? 0) !== input.revision)
          throw invalid(
            "Someone else edited this working copy. Save your text as a separate version.",
          );
        const values = { body: input.body, revision: input.revision + 1 };

        if (current) await copies.where({ policyId, base }).update(values);
        else await copies.create({ policyId, base, ...values });
      }).pipe(Effect.map(txidOf)),
    comment: (actor, policyId, input) =>
      write(actor, "comment on policy", async (ctx) => {
        await policyOf(ctx, policyId);
        const { workspaceId, userId } = ctx.caller;
        const comments = ctx.tx.orm.public.PolicyComment;
        const id = requireId(ID_PREFIXES.policy_comment, input.id, "comment");
        const body = input.body.trim();

        if (!body) throw invalid("Write a comment.");

        if (await comments.where({ workspaceId, policyId, id, authorId: userId }).first()) return;

        if (
          input.parentId &&
          !(await comments
            .where({ workspaceId, policyId, id: input.parentId, parentId: null })
            .first())
        )
          throw notFound("comment thread");
        await comments.create({
          workspaceId,
          policyId,
          id,
          body,
          parentId: input.parentId ?? null,
          quote: input.quote ?? null,
          authorId: userId,
        });
      }).pipe(Effect.map(txidOf)),
    resolveComment: (actor, policyId, id, resolved) =>
      write(actor, "resolve policy comment", async (ctx) => {
        const thread = ctx.tx.orm.public.PolicyComment.where({
          workspaceId: ctx.caller.workspaceId,
          policyId,
          id,
          parentId: null,
        });

        if (!(await thread.first())) throw notFound("comment thread");
        await thread.update({ resolved });
      }).pipe(Effect.map(txidOf)),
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
      }).pipe(Effect.map(txidOf)),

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
          nextReviewAt: addMonths(now, REVIEW_MONTHS[reviewFrequency(policy.reviewFrequency)]),
          updatedAt: now,
        });

        await event({ type: "policy.published", subjectId: policyId, payload: { versionId } });
      }).pipe(Effect.map(txidOf)),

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
      }).pipe(Effect.map(txidOf)),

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
      }).pipe(Effect.map(txidOf)),
  };
}

export class Policies extends Context.Service<Policies, PoliciesService>()(
  "@comp/api/services/Policies",
) {
  static readonly layer = Layer.effect(
    Policies,
    Effect.gen(function* () {
      return makePolicies(yield* ComplianceKit);
    }),
  ).pipe(Layer.provide(ComplianceKit.layer));
}
